// supabase/dashboard/image-seo/index.ts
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
async function aiOpen(admin, kind) {
  let out = null;
  for (const p of providers()) {
    const { data, error } = await admin.rpc("ai_open", { p_kind: kind, p_model: p.model(kind) });
    if (error || !data) return { wait: 0, full: /* @__PURE__ */ new Set() };
    const one = { wait: Number(data.wait) || 0, full: new Set(data.full ?? []) };
    if (!out || one.wait < out.wait) out = one;
    if (!out.wait) break;
  }
  return out ?? { wait: 0, full: /* @__PURE__ */ new Set() };
}
var photoModel = () => Deno.env.get("GROQ_VISION_MODEL") || "qwen/qwen3.8-27b";

// supabase/functions/image-seo/index.ts
import piexif from "npm:piexifjs@1.0.6";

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

// supabase/functions/_shared/cronLog.ts
async function recordCron(admin, job, work) {
  let id = null;
  try {
    const { data } = await admin.from("cron_runs").insert({ job }).select("id").single();
    id = data?.id ?? null;
  } catch {
    id = null;
  }
  const finish = async (patch) => {
    if (!id) return;
    try {
      await admin.from("cron_runs").update({ finished_at: (/* @__PURE__ */ new Date()).toISOString(), ...patch }).eq("id", id);
      if ((/* @__PURE__ */ new Date()).getUTCMinutes() === 7) await admin.from("cron_runs").delete().lt("started_at", new Date(Date.now() - 7 * 864e5).toISOString());
    } catch {
    }
  };
  try {
    const result = await work();
    await finish({ ok: true, result: small(result) });
    return result;
  } catch (e) {
    await finish({ ok: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 500) });
    throw e;
  }
}
function small(v) {
  if (v == null || typeof v !== "object") return { value: v ?? null };
  try {
    const s = JSON.stringify(v);
    return s.length <= 2e3 ? JSON.parse(s) : { note: "result too long to keep", size: s.length };
  } catch {
    return {};
  }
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
async function getFile(admin, path) {
  if (isR2(path)) {
    const res = await r2().fetch(objectUrl(keyOf(path)));
    if (!res.ok) throw new Error(`R2 download failed (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }
  const { data, error } = await admin.storage.from(BUCKET).download(path);
  if (error || !data) throw new Error(error?.message ?? "Download failed");
  return new Uint8Array(await data.arrayBuffer());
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
async function loadMap(admin, businessId) {
  const [{ data: rows }, { data: items }] = await Promise.all([
    admin.from("content_map_rows").select("id, keyword, category, gbp_service, page_url, target_areas, priority, cta_label, cta_url").eq("business_id", businessId).order("position"),
    admin.from("content_map_items").select("id, row_id, kind, text, answer, photo_id, last_used_at").eq("business_id", businessId)
  ]);
  const list = (rows ?? []).filter((r) => r.keyword?.trim());
  return list.length ? { rows: list, items: items ?? [] } : null;
}
var BRIEF_RULES = [
  "Use only the facts and proof given. Never invent prices, results, names, numbers or offers.",
  "Mention the SERVICE once and the AREA once, where they read naturally. Do not repeat the search keyword phrase again and again.",
  "Write for a customer in that area deciding whether to choose this business, not for Google.",
  "Follow the ANGLE."
].join("\n- ");

// supabase/functions/_shared/plan.ts
var IST_MS = 5.5 * 36e5;
function weekdays(perWeek, shift = 0) {
  const n = Math.min(7, Math.max(1, Math.round(perWeek) || 1));
  const fromMonday = [...new Set(Array.from({ length: n }, (_, i) => (Math.round(i * 7 / n) + shift) % 7))];
  return fromMonday.map((d) => (d + 1) % 7).sort((a, b) => a - b);
}
function istDate(t) {
  const x = new Date(t.getTime() + IST_MS);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), dow: x.getUTCDay(), hour: x.getUTCHours() };
}
function istAt(y, m, d, hour2) {
  return new Date(Date.UTC(y, m, d, hour2) - IST_MS);
}
function postsThisWeek(seed, weekStartUtcMs, min, max) {
  const lo = Math.min(7, Math.max(1, Math.round(min) || 1));
  const hi = Math.min(7, Math.max(lo, Math.round(max) || lo));
  let h = 2166136261;
  for (const ch of `${seed}|${weekStartUtcMs}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return lo + (h >>> 0) % (hi - lo + 1);
}
function istWeekStart(t) {
  const s = istDate(t);
  const back = (s.dow + 6) % 7;
  return istAt(s.y, s.m, s.d - back, 0).getTime();
}
function photoWeekdays(seed, weekStartUtcMs, P) {
  return weekdays(P.weekMix === "random" ? postsThisWeek(`${seed}|photos`, weekStartUtcMs, P.minPerWeek, P.maxPerWeek) : P.perWeek, 1);
}

// supabase/functions/image-seo/index.ts
var BATCH = 8;
var LINK_DAILY = 100;
var COLS = "id, business_id, url, path, source, notes, seo_description, seo_filename, seo_path, seo_url, geo_lat, geo_lng, optimized_at, gbp_uploaded_media, seo_error, created_at";
var slug = (s, max = 60) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/g, "");
function cityFrom(address) {
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  const i = parts.findIndex((p) => /\d{6}/.test(p) || /karnataka|maharashtra|tamil nadu|kerala|telangana|andhra|gujarat|delhi|west bengal|india/i.test(p));
  return i > 0 ? parts[i - 1].replace(/\d+/g, "").trim() : parts.length > 1 ? parts[parts.length - 2] : "";
}
async function context(admin, businessId) {
  const [{ data: b }, { data: audit }, profile, map, logic] = await Promise.all([
    admin.from("businesses").select("id, name, address, image_seo").eq("id", businessId).maybeSingle(),
    admin.from("business_audits").select("keywords, report").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    loadProfile(admin, businessId),
    loadMap(admin, businessId).catch(() => null),
    loadLogic(admin, businessId)
  ]);
  if (!b) throw new Error("Business not found");
  const rb = audit?.report?.business ?? {};
  const center = audit?.report?.center ?? null;
  const address = String(rb.address || b.address || "");
  return {
    name: String(rb.name || b.name || ""),
    category: String(rb.category || ""),
    city: cityFrom(address),
    // Business page keywords first, then the latest audit's
    keywords: pickKeywords(profile, audit?.keywords, 10),
    lat: rb.lat ?? center?.lat ?? null,
    lng: rb.lng ?? center?.lng ?? null,
    settings: b.image_seo ?? {},
    // Train Local Octo: website summary, tone, notes for Images
    extra: trainingLines(profile, ["images"]),
    // Content Map rows: a photo that shows one of these services is described with that service + one of its areas
    mapRows: map?.rows ?? [],
    // Rules & Logic → Photos: the agency's extra rules for photo descriptions
    rules: extraRules(logic.photos.instructions)
  };
}
function waitFrom(msg) {
  const m = msg.match(/try again in ((?:\d+(?:\.\d+)?[hms]){1,3})/i);
  if (!m) return null;
  let ms = 0;
  for (const [, n, u] of m[1].matchAll(/(\d+(?:\.\d+)?)([hms])/gi)) ms += Number(n) * (u.toLowerCase() === "h" ? 36e5 : u.toLowerCase() === "m" ? 6e4 : 1e3);
  return Math.round(ms);
}
var RETRY_PREFIX = "Will retry: ";
var MAX_RETRIES = 6;
var isTemporary = (msg) => /rate limit|429|too many requests|timed? ?out|timeout|overloaded|temporarily|unavailable|50[0234]|fetch failed|network/i.test(msg);
async function vision(w, url, ctx, focus) {
  const model = photoModel();
  const prompt = `This photo belongs to "${ctx.name}"${ctx.category ? ` (${ctx.category})` : ""}${ctx.city ? ` in ${ctx.city}` : ""}. It will be uploaded to its Google Business Profile.
${focus ? `Keyword for this photo: "${focus}"` : "No keyword for this photo."}
${ctx.mapRows.length ? `Services of this business: ${ctx.mapRows.map((r) => `"${r.gbp_service || r.keyword}"`).join(", ")}. If the photo clearly shows one of them, put it in "service" exactly as written; otherwise "service": "".
` : ""}Reply with JSON only:
{"caption": "one plain sentence saying exactly what is visible",${ctx.mapRows.length ? '\n "service": "",' : ""}
 "description": "1 or 2 natural sentences (max 220 characters) describing the photo for Google, mentioning the business name and city once${focus ? ` and including the keyword "${focus}" word for word` : ""}",
 "keywords": "3 to 6 words naming what the photo shows, for the file name, e.g. computer lab students practical"}
Describe only what is really in the photo. No hashtags, no emojis.${ctx.extra ? `
${ctx.extra}` : ""}${ctx.rules}`;
  const call = () => aiFetch(w, { model, temperature: 0.3, max_completion_tokens: 500, messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url } }] }] }, 4e4);
  let res = await call();
  let body = await res.json().catch(() => ({}));
  if (res.status === 429) {
    const ms = waitFrom(String(body?.error?.message ?? ""));
    if (ms != null && ms <= 2e4) {
      await new Promise((r) => setTimeout(r, ms + 500));
      res = await call();
      body = await res.json().catch(() => ({}));
    }
  }
  if (res.status === 429) throw busyFrom(res, body);
  if (!res.ok) throw new Error(`Vision model: ${body?.error?.message ?? res.status}`);
  const text = String(body?.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "");
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  const j = s >= 0 && e > s ? JSON.parse(text.slice(s, e + 1)) : {};
  return { caption: String(j.caption ?? "").slice(0, 200), description: String(j.description ?? "").slice(0, 300), keywords: String(j.keywords ?? ""), service: String(j.service ?? "").trim() };
}
function toBinary(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return s;
}
function fromBinary(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
  return out;
}
var rational = (d) => {
  const a = Math.abs(d);
  const deg = Math.floor(a);
  const min = Math.floor((a - deg) * 60);
  const sec = Math.round(((a - deg) * 60 - min) * 60 * 100);
  return [[deg, 1], [min, 1], [sec, 100]];
};
var ascii = (s) => s.replace(/[^\x20-\x7e]/g, "");
function geotag(jpeg, lat, lng, description, artist) {
  const exif = { "0th": { [piexif.ImageIFD.ImageDescription]: ascii(description), [piexif.ImageIFD.Artist]: ascii(artist) }, Exif: {}, GPS: {} };
  if (lat != null && lng != null) {
    exif.GPS = {
      [piexif.GPSIFD.GPSVersionID]: [2, 3, 0, 0],
      [piexif.GPSIFD.GPSLatitudeRef]: lat >= 0 ? "N" : "S",
      [piexif.GPSIFD.GPSLatitude]: rational(lat),
      [piexif.GPSIFD.GPSLongitudeRef]: lng >= 0 ? "E" : "W",
      [piexif.GPSIFD.GPSLongitude]: rational(lng)
    };
  }
  return fromBinary(piexif.insert(piexif.dump(exif), toBinary(jpeg)));
}
function readExisting(jpeg) {
  try {
    const ex = piexif.load(toBinary(jpeg));
    const desc = String(ex?.["0th"]?.[piexif.ImageIFD.ImageDescription] ?? "").replace(/\0/g, "").trim();
    const g = ex?.GPS ?? {};
    const lat = g[piexif.GPSIFD.GPSLatitude];
    const lng = g[piexif.GPSIFD.GPSLongitude];
    if (!desc || !lat || !lng) return null;
    const dec = (r) => r[0][0] / r[0][1] + r[1][0] / r[1][1] / 60 + r[2][0] / r[2][1] / 3600;
    const la = dec(lat) * (g[piexif.GPSIFD.GPSLatitudeRef] === "S" ? -1 : 1);
    const ln = dec(lng) * (g[piexif.GPSIFD.GPSLongitudeRef] === "W" ? -1 : 1);
    return Number.isFinite(la) && Number.isFinite(ln) ? { description: desc.slice(0, 300), lat: la, lng: ln } : null;
  } catch {
    return null;
  }
}
async function checkExisting(admin, p, token) {
  if (p.source === "gbp" && p.gbp_media_id && token) {
    try {
      const m = await gbp(token, `https://mybusiness.googleapis.com/v4/${p.gbp_media_id}`);
      const d = String(m?.description ?? "").trim();
      if (d) {
        await admin.from("business_photos").update({ seo_description: d.slice(0, 300), optimized_at: (/* @__PURE__ */ new Date()).toISOString(), seo_error: null }).eq("id", p.id);
        return true;
      }
    } catch {
    }
  }
  try {
    const res = await fetch(p.url);
    if (!res.ok) return false;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!(bytes[0] === 255 && bytes[1] === 216)) return false;
    const ex = readExisting(bytes);
    if (!ex) return false;
    await admin.from("business_photos").update({ seo_description: ex.description, geo_lat: ex.lat, geo_lng: ex.lng, optimized_at: (/* @__PURE__ */ new Date()).toISOString(), seo_error: null }).eq("id", p.id);
    return true;
  } catch {
    return false;
  }
}
async function scan(admin, businessId) {
  const { data: photos } = await admin.from("business_photos").select(`${COLS}, gbp_media_id`).eq("business_id", businessId).is("optimized_at", null).order("created_at", { ascending: false }).limit(40);
  if (!photos?.length) return { checked: 0, alreadyOptimized: 0 };
  let token = null;
  if (photos.some((p) => p.source === "gbp")) {
    try {
      token = (await accessTokenFor(admin, businessId)).token;
    } catch {
      token = null;
    }
  }
  let found = 0;
  for (let i = 0; i < photos.length; i += 5) {
    const r = await Promise.all(photos.slice(i, i + 5).map((p) => checkExisting(admin, p, token)));
    found += r.filter(Boolean).length;
  }
  return { checked: photos.length, alreadyOptimized: found };
}
async function optimizeOne(admin, p, ctx, conn, uploadNow = true) {
  try {
    const res = await fetch(p.url);
    if (!res.ok) throw new Error(`Could not read the photo (${res.status})`);
    const type = (res.headers.get("content-type") ?? "").split(";")[0];
    let bytes = new Uint8Array(await res.arrayBuffer());
    const hash = [...String(p.id)].reduce((a, c) => a + c.charCodeAt(0), 0);
    let focus = ctx.mapRows.length ? "" : ctx.keywords.length ? ctx.keywords[hash % ctx.keywords.length] : "";
    const v = await vision({ admin, businessId: p.business_id, work: "Photo descriptions" }, p.url, ctx, focus);
    let description = v.description || v.caption || `${ctx.name}${ctx.city ? `, ${ctx.city}` : ""}`;
    const row = v.service ? ctx.mapRows.find((r) => (r.gbp_service || r.keyword).toLowerCase() === v.service.toLowerCase()) : void 0;
    const area = row ? (row.target_areas ?? [])[hash % Math.max(1, (row.target_areas ?? []).length)] ?? "" : "";
    if (row) {
      const service = row.gbp_service || row.keyword;
      const lower = description.toLowerCase();
      const add = [!lower.includes(service.toLowerCase()) ? service : "", area && !lower.includes(area.toLowerCase()) ? area : ""].filter(Boolean);
      if (add.length) description = `${description.replace(/\.?\s*$/, "")} \xB7 ${add.join(", ")}`.slice(0, 300);
      focus = area ? `${service} ${area}` : service;
    } else if (ctx.mapRows.length && ctx.keywords.length) {
      focus = ctx.keywords[hash % ctx.keywords.length];
      if (!description.toLowerCase().includes(focus.toLowerCase())) description = `${description.replace(/\.?\s*$/, "")} \xB7 ${focus}`.slice(0, 300);
    }
    if (!row && !ctx.mapRows.length && focus && !description.toLowerCase().includes(focus.toLowerCase())) description = `${description.replace(/\.?\s*$/, "")} \xB7 ${focus}`.slice(0, 300);
    const isJpeg = type === "image/jpeg" || bytes[0] === 255 && bytes[1] === 216;
    const ext = isJpeg ? "jpg" : type === "image/png" ? "png" : "webp";
    const inKw = focus && ctx.city && focus.toLowerCase().includes(ctx.city.toLowerCase());
    const name = [slug(ctx.name, 40), slug(focus, 40), inKw ? "" : slug(ctx.city, 20), slug(v.keywords, 40)].filter(Boolean).join("-") || "photo";
    const filename = `${name}-${String(p.id).slice(0, 4)}.${ext}`;
    let geoLat = null;
    let geoLng = null;
    if (isJpeg) {
      bytes = geotag(bytes, ctx.lat, ctx.lng, description, ctx.name);
      if (ctx.lat != null && ctx.lng != null) [geoLat, geoLng] = [ctx.lat, ctx.lng];
    }
    const { path, url } = await putFile(admin, `${p.business_id}/seo/${filename}`, bytes, isJpeg ? "image/jpeg" : type || "image/jpeg", { upsert: true });
    if (p.seo_path && p.seo_path !== path) await removeFiles(admin, [p.seo_path]);
    let gbpName = p.gbp_uploaded_media ?? null;
    let note = null;
    let uploadedAt = null;
    if (uploadNow && ctx.settings.uploadToGoogle && conn && p.source !== "gbp" && !gbpName) {
      try {
        const m = await gbp(conn.token, `${conn.base}/media`, {
          method: "POST",
          body: JSON.stringify({ mediaFormat: "PHOTO", locationAssociation: { category: "ADDITIONAL" }, sourceUrl: url, description })
        });
        gbpName = m?.name ?? null;
        if (gbpName) uploadedAt = (/* @__PURE__ */ new Date()).toISOString();
      } catch (e) {
        note = `Optimized, but the Google upload failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    await admin.from("business_photos").update({
      seo_description: description,
      seo_filename: filename,
      seo_path: path,
      seo_url: url,
      geo_lat: geoLat,
      geo_lng: geoLng,
      optimized_at: (/* @__PURE__ */ new Date()).toISOString(),
      gbp_uploaded_media: gbpName,
      ...uploadedAt ? { gbp_uploaded_at: uploadedAt } : {},
      seo_error: note,
      notes: { ...p.notes ?? {}, caption: p.notes?.caption || v.caption }
    }).eq("id", p.id);
    return { id: p.id, ok: true };
  } catch (e) {
    if (e instanceof AiBusy) return { id: p.id, ok: false, error: e.message, busy: true };
    const msg = (e instanceof Error ? e.message : String(e)).replace(RETRY_PREFIX, "");
    const tries = Number(p.notes?.retries ?? 0) + 1;
    if (isTemporary(msg) && tries <= MAX_RETRIES) {
      const wait = Math.min(6 * 36e5, Math.max(waitFrom(msg) ?? 0, 10 * 6e4 * 2 ** (tries - 1)));
      await admin.from("business_photos").update({ seo_error: (RETRY_PREFIX + msg).slice(0, 400), notes: { ...p.notes ?? {}, retries: tries, retryAt: new Date(Date.now() + wait).toISOString() } }).eq("id", p.id);
    } else await admin.from("business_photos").update({ seo_error: msg.slice(0, 400) }).eq("id", p.id);
    return { id: p.id, ok: false, error: msg };
  }
}
async function googleFor(admin, businessId) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (!conn.account_name || !conn.location_name) return null;
    return { token, base: `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}` };
  } catch {
    return null;
  }
}
async function optimize(admin, businessId, photoIds, limit = BATCH, uploadNow = true) {
  const ctx = await context(admin, businessId);
  if (!photoIds?.length) await scan(admin, businessId);
  let q = admin.from("business_photos").select(COLS).eq("business_id", businessId);
  q = photoIds?.length ? q.in("id", photoIds.slice(0, BATCH)) : q.is("optimized_at", null).is("seo_error", null).order("created_at", { ascending: false }).limit(Math.min(BATCH, limit));
  const { data: photos } = await q;
  if (!photos?.length) return { optimized: 0, failed: 0, results: [] };
  const conn = ctx.settings.uploadToGoogle ? await googleFor(admin, businessId) : null;
  const results = [];
  for (let i = 0; i < photos.length; i += 3) results.push(...await Promise.all(photos.slice(i, i + 3).map((p) => optimizeOne(admin, p, ctx, conn, uploadNow))));
  return { optimized: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}
async function optimizeClip(admin, c, ctx, conn) {
  try {
    if (!c.thumb_url) throw new Error("This video has no preview frame to describe");
    const hash = [...String(c.id)].reduce((a, ch) => a + ch.charCodeAt(0), 0);
    const focus = ctx.keywords.length ? ctx.keywords[hash % ctx.keywords.length] : "";
    const v = await vision({ admin, businessId: c.business_id, work: "Photo descriptions" }, c.thumb_url, ctx, focus);
    let description = (v.description || v.caption || `${ctx.name}${ctx.city ? `, ${ctx.city}` : ""}`).replace(/\bphoto\b/gi, "video");
    if (focus && !description.toLowerCase().includes(focus.toLowerCase())) description = `${description.replace(/\.?\s*$/, "")} \xB7 ${focus}`.slice(0, 300);
    const ext = /\.mov$/i.test(c.path) ? "mov" : "mp4";
    const inKw = focus && ctx.city && focus.toLowerCase().includes(ctx.city.toLowerCase());
    const name = [slug(ctx.name, 40), slug(focus, 40), inKw ? "" : slug(ctx.city, 20), slug(v.keywords, 40)].filter(Boolean).join("-") || "video";
    const filename = `${name}-${String(c.id).slice(0, 4)}.${ext}`;
    const bytes = await getFile(admin, c.path);
    const { path, url } = await putFile(admin, `${c.business_id}/seo/${filename}`, bytes, ext === "mov" ? "video/quicktime" : "video/mp4", { upsert: true });
    if (c.seo_path && c.seo_path !== path) await removeFiles(admin, [c.seo_path]);
    let media = c.gbp_media_name ?? null;
    let uploadedAt = null;
    let note = null;
    if (ctx.settings.uploadToGoogle && conn && !media) {
      try {
        const m = await gbp(conn.token, `${conn.base}/media`, {
          method: "POST",
          body: JSON.stringify({ mediaFormat: "VIDEO", locationAssociation: { category: "ADDITIONAL" }, sourceUrl: url, description })
        });
        media = m?.name ?? null;
        if (media) uploadedAt = (/* @__PURE__ */ new Date()).toISOString();
      } catch (e) {
        note = `Optimized, but the Google upload failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    await admin.from("business_clips").update({ seo_description: description, seo_filename: filename, seo_path: path, seo_url: url, optimized_at: (/* @__PURE__ */ new Date()).toISOString(), gbp_media_name: media, ...uploadedAt ? { gbp_uploaded_at: uploadedAt } : {}, seo_error: note }).eq("id", c.id);
    return { id: c.id, ok: !note, error: note ?? void 0 };
  } catch (e) {
    if (e instanceof AiBusy) return { id: c.id, ok: false, error: e.message, busy: true };
    const msg = e instanceof Error ? e.message : String(e);
    await admin.from("business_clips").update({ seo_error: msg.slice(0, 400) }).eq("id", c.id);
    return { id: c.id, ok: false, error: msg };
  }
}
async function optimizeClips(admin, businessId, clipIds, limit = 2) {
  let q = admin.from("business_clips").select("*").eq("business_id", businessId).is("gbp_uploaded_at", null);
  q = clipIds?.length ? q.in("id", clipIds.slice(0, 4)) : q.is("optimized_at", null).is("seo_error", null).order("created_at", { ascending: true }).limit(limit);
  const { data: clips, error } = await q;
  if (error || !clips?.length) return { optimized: 0, failed: 0, results: [] };
  const ctx = await context(admin, businessId);
  const conn = ctx.settings.uploadToGoogle ? await googleFor(admin, businessId) : null;
  const results = [];
  for (const c of clips) results.push(await optimizeClip(admin, c, ctx, conn));
  return { optimized: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}
async function dripUpload(admin, businessId, perWeek) {
  const { data: last } = await admin.from("business_photos").select("gbp_uploaded_at").eq("business_id", businessId).neq("source", "gbp").not("gbp_uploaded_at", "is", null).order("gbp_uploaded_at", { ascending: false }).limit(1).maybeSingle();
  void perWeek;
  const now = /* @__PURE__ */ new Date();
  const L = (await loadLogic(admin, businessId)).photos;
  const t = istDate(now);
  const week = istWeekStart(now);
  const days = photoWeekdays(businessId, week, L);
  const todayIdx = (t.dow + 6) % 7;
  const dueSoFar = days.filter((d) => {
    const idx = (d + 6) % 7;
    return idx < todayIdx || idx === todayIdx && t.hour >= L.hour;
  }).length;
  if (!dueSoFar) return false;
  const { count: doneThisWeek } = await admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", businessId).neq("source", "gbp").gte("gbp_uploaded_at", new Date(week).toISOString());
  if ((doneThisWeek ?? 0) >= dueSoFar) return false;
  if (last?.gbp_uploaded_at) {
    const a = istDate(new Date(last.gbp_uploaded_at));
    const b = istDate(now);
    if (a.y === b.y && a.m === b.m && a.d === b.d) return false;
  }
  const { data: p } = await admin.from("business_photos").select("id, seo_url, seo_description").eq("business_id", businessId).neq("source", "gbp").is("gbp_uploaded_media", null).is("seo_error", null).not("seo_url", "is", null).order("optimized_at", { ascending: true }).limit(1).maybeSingle();
  if (!p) return false;
  const conn = await googleFor(admin, businessId);
  if (!conn) return false;
  try {
    const m = await gbp(conn.token, `${conn.base}/media`, {
      method: "POST",
      body: JSON.stringify({ mediaFormat: "PHOTO", locationAssociation: { category: "ADDITIONAL" }, sourceUrl: p.seo_url, description: p.seo_description ?? "" })
    });
    await admin.from("business_photos").update({ gbp_uploaded_media: m?.name ?? null, gbp_uploaded_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", p.id);
    return true;
  } catch (e) {
    await admin.from("business_photos").update({ seo_error: `Google upload failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 400) }).eq("id", p.id);
    return false;
  }
}
async function fromLink(admin, input) {
  const k = String(input.k ?? "").toLowerCase();
  if (!/^[a-z0-9_-]{1,60}$/.test(k)) return json({ error: "Link not found" }, 404);
  const find = async (col) => (await admin.from("businesses").select("id, upload_password, image_seo").eq(col, k).maybeSingle()).data;
  const b = (/^[a-f0-9]{24}$/.test(k) ? await find("public_key") : null) ?? await find("review_slug");
  if (!b) return json({ error: "Link not found" }, 404);
  if (!b.upload_password || !safeEqual(String(input.password ?? ""), b.upload_password)) {
    await new Promise((r3) => setTimeout(r3, 800));
    return json({ error: "Wrong password" }, 401);
  }
  const all = (Array.isArray(input.photoIds) ? input.photoIds : []).map(String);
  const asked = all.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, BATCH);
  const clipIds = all.map((id) => id.match(/^v-([0-9a-f-]{36})$/i)?.[1]).filter(Boolean).slice(0, 6);
  if (!asked.length && !clipIds.length) return json({ error: "Choose a photo first" }, 400);
  if (clipIds.length) {
    if (input.action === "link-delete") {
      const { data: rows } = await admin.from("business_clips").select("id, path, thumb_path, seo_path").eq("business_id", b.id).in("id", clipIds).is("gbp_uploaded_at", null);
      const list = rows ?? [];
      if (list.length) {
        await admin.from("business_clips").delete().in("id", list.map((c) => c.id));
        await removeFiles(admin, list.flatMap((c) => [c.path, c.thumb_path, c.seo_path]).filter(Boolean));
      }
      if (!asked.length) return json({ deleted: list.length, skipped: clipIds.length - list.length });
    } else {
      const r3 = await optimizeClips(admin, b.id, clipIds);
      if (!asked.length) return json({ optimized: r3.optimized, failed: r3.failed, error: r3.results.find((x) => !x.ok)?.error ?? "" });
    }
  }
  const { data } = await admin.from("business_photos").select("id, path, seo_path, source, optimized_at").eq("business_id", b.id).in("id", asked).neq("source", "gbp").is("gbp_uploaded_at", null).is("gbp_uploaded_media", null);
  const photos = data ?? [];
  if (input.action === "link-delete") {
    const own = photos.filter((p) => p.source === "link");
    if (own.length) {
      const { error } = await admin.from("business_photos").delete().in("id", own.map((p) => p.id));
      if (error) return json({ error: error.message }, 500);
      await removeFiles(admin, own.flatMap((p) => [p.path, p.seo_path]).filter(Boolean)).catch((e) => console.error("link delete files", String(e)));
    }
    return json({ deleted: own.length, skipped: asked.length - own.length });
  }
  const ids = photos.filter((p) => !p.optimized_at).map((p) => p.id);
  if (!ids.length) return json({ optimized: 0, failed: 0, error: "" });
  const { count } = await admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", b.id).gte("optimized_at", new Date(Date.now() - 864e5).toISOString());
  const left = LINK_DAILY - (count ?? 0);
  if (left <= 0) return json({ error: `The limit of ${LINK_DAILY} photos a day is reached. Please try again tomorrow.` }, 429);
  const r = await optimize(admin, b.id, ids.slice(0, left), BATCH, b.image_seo?.auto !== true);
  return json({ optimized: r.optimized, failed: r.failed, error: r.results.find((x) => !x.ok)?.error ?? "" });
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const input = await req.json().catch(() => ({}));
  if (input.action === "link-optimize" || input.action === "link-delete") {
    try {
      return await fromLink(admin, input);
    } catch (e) {
      console.error("link", e);
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }
  if (input.action === "cron") {
    const given = req.headers.get("x-cron-secret") ?? new URL(req.url).searchParams.get("secret") ?? "";
    const secret = Deno.env.get("CRON_SECRET") ?? "";
    if (!secret || !safeEqual(given, secret)) return json({ error: "Not allowed" }, 401);
    const work = recordCron(admin, "image-seo", () => cronRun(admin)).then((r) => console.log("cron", JSON.stringify(r))).catch((e) => console.error("cron", String(e)));
    const rt = globalThis.EdgeRuntime;
    if (rt?.waitUntil) {
      rt.waitUntil(work);
      return json({ started: true }, 202);
    }
    await work;
    return json({ started: true });
  }
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  if (!await isAgency(admin, user.id)) return json({ error: "Image SEO is available to agency logins only for now" }, 403);
  try {
    if (input.action === "save") {
      const { data: p } = await admin.from("business_photos").select(COLS).eq("id", input.photoId ?? "").maybeSingle();
      if (!p) return json({ error: "Photo not found" }, 404);
      if (!await isMember(admin, user.id, p.business_id)) return json({ error: "Not allowed" }, 403);
      const description = String(input.description ?? "").trim().slice(0, 300);
      if (!description) return json({ error: "Description is empty" }, 400);
      let note = null;
      if (p.seo_path && /\.jpe?g$/i.test(p.seo_path)) {
        try {
          const ctx = await context(admin, p.business_id);
          const bytes = geotag(await getFile(admin, p.seo_path), p.geo_lat, p.geo_lng, description, ctx.name);
          const key = p.seo_path.startsWith("r2:") ? p.seo_path.slice(3) : p.seo_path;
          const saved = await putFile(admin, key, bytes, "image/jpeg", { upsert: true });
          if (saved.path !== p.seo_path) await removeFiles(admin, [p.seo_path]);
          await admin.from("business_photos").update({ seo_path: saved.path, seo_url: saved.url }).eq("id", p.id);
        } catch (e) {
          console.error("exif update", String(e));
        }
      }
      if (p.gbp_uploaded_media) {
        const conn = await googleFor(admin, p.business_id);
        if (conn) {
          try {
            await gbp(conn.token, `https://mybusiness.googleapis.com/v4/${p.gbp_uploaded_media}?updateMask=description`, { method: "PATCH", body: JSON.stringify({ description }) });
          } catch (e) {
            note = `Saved here, but Google did not accept the change: ${e instanceof Error ? e.message : String(e)}`;
          }
        }
      }
      await admin.from("business_photos").update({ seo_description: description, seo_error: note }).eq("id", p.id);
      return json({ ok: true, note });
    }
    const businessId = input.businessId ?? "";
    if (!businessId) return json({ error: "businessId is required" }, 400);
    if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
    if (input.action === "optimize") return json(await optimize(admin, businessId, input.photoIds, input.limit));
    if (input.action === "scan") return json(await scan(admin, businessId));
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
async function cronRun(admin) {
  const started = Date.now();
  const { data: businesses } = await admin.from("businesses").select("id, image_seo").eq("image_seo->>auto", "true").limit(500);
  const list = businesses ?? [];
  const byId = new Map(list.map((b) => [b.id, b.image_seo ?? {}]));
  let uploaded = 0;
  for (const b of list) if (byId.get(b.id)?.uploadToGoogle && await dripUpload(admin, b.id, byId.get(b.id)?.perWeek)) uploaded++;
  if ((/* @__PURE__ */ new Date()).getUTCMinutes() % 15 === 0) for (const b of list) await scan(admin, b.id).catch(() => null);
  const L = (await loadLogic(admin, null)).photos;
  const size = Math.min(5, Math.max(1, Number(L.optimizeBatch) || 3));
  const every = Math.min(60, Math.max(15, Number(L.optimizeEverySec) || 30)) * 1e3;
  let done = 0;
  const tried = /* @__PURE__ */ new Set();
  let open = /* @__PURE__ */ new Set();
  for (let round = 0; round * every < 6e4 && list.length; round++) {
    const wait = started + round * every - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const ai = await aiOpen(admin, "photo");
    open = new Set(ai.wait ? [] : [...byId.keys()].filter((id) => !ai.full.has(id)));
    if (!open.size) break;
    const { data: next } = await admin.from("business_photos").select("id, business_id").in("business_id", [...open]).is("optimized_at", null).is("seo_error", null).order("created_at", { ascending: true }).limit(size + tried.size);
    const batch = (next ?? []).filter((p) => !tried.has(p.id)).slice(0, size);
    if (batch.length < size) {
      const { data: again } = await admin.from("business_photos").select("id, business_id, notes").in("business_id", [...open]).is("optimized_at", null).or(`seo_error.like."${RETRY_PREFIX}*",seo_error.like."Vision model: Rate limit*"`).order("created_at", { ascending: true }).limit(50);
      for (const p of again ?? []) {
        if (batch.length >= size) break;
        if (tried.has(p.id) || p.notes?.retryAt && new Date(p.notes.retryAt).getTime() > Date.now()) continue;
        batch.push(p);
      }
    }
    if (!batch.length) break;
    batch.forEach((p) => tried.add(p.id));
    const groups = /* @__PURE__ */ new Map();
    for (const p of batch) groups.set(p.business_id, [...groups.get(p.business_id) ?? [], p.id]);
    const rs = await Promise.all(
      [...groups].map(([bid, ids]) => optimize(admin, bid, ids, ids.length, !byId.get(bid)?.uploadToGoogle).catch(() => ({ optimized: 0, failed: ids.length })))
    );
    done += rs.reduce((a, r) => a + r.optimized + r.failed, 0);
  }
  for (const b of list.filter((x) => open.has(x.id))) {
    const c = await optimizeClips(admin, b.id, void 0, 1).catch(() => ({ optimized: 0, failed: 0 }));
    done += c.optimized + c.failed;
    if (c.optimized + c.failed) break;
  }
  return { processed: done, uploaded, batch: size, everySec: every / 1e3 };
}
export {
  geotag,
  readExisting,
  slug
};
