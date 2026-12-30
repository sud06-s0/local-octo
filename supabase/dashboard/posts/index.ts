// supabase/dashboard/posts/index.ts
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
  const { data: have } = await admin.from("business_photos").select("id, gbp_media_id, gbp_uploaded_at").eq("business_id", businessId).not("gbp_media_id", "is", null);
  const already = new Set((have ?? []).map((r) => r.gbp_media_id));
  const dates = new Map(lists.flat().map((m) => [m?.name, m?.createTime]));
  const undated = (have ?? []).filter((r) => !r.gbp_uploaded_at && dates.get(r.gbp_media_id));
  for (let i = 0; i < undated.length; i += 20)
    await Promise.all(undated.slice(i, i + 20).map((r) => admin.from("business_photos").update({ gbp_uploaded_at: dates.get(r.gbp_media_id) }).eq("id", r.id)));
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
            gbp_uploaded_at: m.createTime ?? null,
            // when it was added to Google, not when it was imported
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
function briefLines(b) {
  return [
    `SERVICE: ${b.service}`,
    b.area ? `AREA: ${b.area}` : "",
    `ANGLE: ${b.angle}`,
    b.fact ? `FACT (true, use it): ${b.fact.text}` : "",
    b.more.length ? `OTHER TRUE FACTS (background; use one only if it fits the ANGLE): ${b.more.join(" | ")}` : "",
    b.proof ? `PROOF (real, use it in your own words): ${b.proof.text}` : "",
    b.question ? `CUSTOMER QUESTION: ${b.question.text}
ANSWER (from the business): ${b.question.answer}` : "",
    b.rules ? `EXTRA RULES (from the agency): ${b.rules}` : ""
  ].filter(Boolean).join("\n");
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
function overlap(a, b) {
  const A = new Set(a.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  const B = new Set(b.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  if (!A.size) return 0;
  let same = 0;
  for (const w of A) if (B.has(w)) same++;
  return same / A.size;
}
var numbers = (s) => [...s.matchAll(/(?:₹|rs\.?\s?)?\d[\d,.]*\s?(?:%|kg|km|years?|yrs?|months?|days?|hours?|hrs?|am|pm|lakh|k)?/gi)].map((m) => m[0].replace(/[\s,]/g, "").toLowerCase());
function checkDraft(text, allowed, recent, limit = 0.6) {
  if (recent.some((r) => overlap(text, r) > limit)) return "similar";
  const y = (/* @__PURE__ */ new Date()).getFullYear();
  const ok = /* @__PURE__ */ new Set([...numbers(allowed), String(y), String(y + 1)]);
  const bare = (n) => n.replace(/[^\d.]/g, "");
  const okBare = new Set([...ok].map(bare));
  if (numbers(text).some((n) => !ok.has(n) && !okBare.has(bare(n)) && Number(bare(n)) > 3)) return "invented";
  return "ok";
}

// supabase/functions/_shared/plan.ts
var IST_MS = 5.5 * 36e5;
var POST_HOUR_IST = 11;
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
function postSlots(after, perWeek, count, hour2 = POST_HOUR_IST) {
  const days = new Set(weekdays(perWeek));
  const out = [];
  const s = istDate(after);
  for (let i = 1; out.length < count && i < 400; i++) {
    const t = istAt(s.y, s.m, s.d + i, hour2);
    if (days.has(istDate(t).dow)) out.push(t);
  }
  return out;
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
function postSlotsMixed(after, count, hour2, seed, min, max) {
  const out = [];
  const s = istDate(after);
  for (let i = 1; out.length < count && i < 400; i++) {
    const t = istAt(s.y, s.m, s.d + i, hour2);
    const n = postsThisWeek(seed, istWeekStart(t), min, max);
    if (weekdays(n).includes(istDate(t).dow)) out.push(t);
  }
  return out;
}

// supabase/functions/_shared/social.ts
var CHANNELS = ["facebook", "instagram", "linkedin"];
var platformOf = (c) => c === "linkedin" ? "linkedin" : "meta";
var GRAPH_VERSION = "v25.0";
var GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
var LI_VERSION = "202609";
var ENV = {
  meta: ["META_APP_ID", "META_APP_SECRET"],
  linkedin: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
  youtube: ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"]
};
function cfg(p) {
  const [a, b] = ENV[p];
  const id = Deno.env.get(a) ?? "";
  const secret = Deno.env.get(b) ?? "";
  if (!id || !secret) throw new Error(`${a} / ${b} are not set in Supabase secrets`);
  return { id, secret };
}
async function graph(path, init = {}) {
  const res = await fetch(path.startsWith("http") ? path : `${GRAPH}${path}`, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.error) throw new Error(`Facebook: ${body?.error?.error_user_msg || body?.error?.message || `error ${res.status}`}`);
  return body;
}
var form = (o) => ({ method: "POST", body: new URLSearchParams(o) });
function liHeaders(token, json2 = true) {
  return {
    Authorization: `Bearer ${token}`,
    "LinkedIn-Version": LI_VERSION,
    "X-Restli-Protocol-Version": "2.0.0",
    ...json2 ? { "Content-Type": "application/json" } : {}
  };
}
async function li(path, token, init = {}) {
  const res = await fetch(path.startsWith("http") ? path : `https://api.linkedin.com${path}`, { ...init, headers: { ...liHeaders(token), ...init.headers ?? {} } });
  const text = await res.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { message: text.slice(0, 200) };
  }
  if (!res.ok) throw new Error(`LinkedIn: ${body?.message || `error ${res.status}`}`);
  return { body, res };
}
async function linkedinToken(admin, conn) {
  const exp = conn.user_token_expires_at ? new Date(conn.user_token_expires_at).getTime() : Infinity;
  if (exp - Date.now() > 24 * 36e5) return conn.user_token;
  if (!conn.refresh_token) {
    if (exp > Date.now()) return conn.user_token;
    throw new Error("LinkedIn sign-in has expired. Connect LinkedIn again in Automate Posting \u2192 Social media.");
  }
  const { id, secret } = cfg("linkedin");
  const res = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: conn.refresh_token, client_id: id, client_secret: secret })
  });
  const t = await res.json().catch(() => ({}));
  if (!res.ok || !t.access_token) throw new Error("LinkedIn sign-in has expired. Connect LinkedIn again in Automate Posting \u2192 Social media.");
  const patch = { user_token: t.access_token, user_token_expires_at: t.expires_in ? new Date(Date.now() + t.expires_in * 1e3).toISOString() : null };
  if (t.refresh_token) patch.refresh_token = t.refresh_token;
  await admin.from("social_connections").update(patch).eq("id", conn.id);
  return String(t.access_token);
}
var withLink = (text, link) => link && !text.includes(link) ? `${text.trim()}

${link}` : text.trim();
async function postFacebook(conn, text, link, image) {
  const token = conn.page_token;
  if (image) {
    const r3 = await graph(`/${conn.page_id}/photos`, form({ url: image, message: withLink(text, link), access_token: token }));
    return `https://www.facebook.com/${r3.post_id || r3.id}`;
  }
  const r = await graph(`/${conn.page_id}/feed`, form({ message: text.trim(), ...link ? { link } : {}, access_token: token }));
  return `https://www.facebook.com/${r.id}`;
}
async function postInstagram(conn, text, image) {
  if (!conn.ig_id) throw new Error("No Instagram professional account is linked to this Facebook Page");
  if (!image) throw new Error("Instagram posts need a photo");
  const token = conn.page_token;
  const c = await graph(`/${conn.ig_id}/media`, form({ image_url: image, caption: text.trim().slice(0, 2200), access_token: token }));
  for (let i = 0; i < 10; i++) {
    const s = await graph(`/${c.id}?fields=status_code&access_token=${encodeURIComponent(token)}`).catch(() => ({}));
    if (s.status_code === "FINISHED") break;
    if (s.status_code === "ERROR" || s.status_code === "EXPIRED") throw new Error("Instagram could not use this photo (it needs a JPEG between 4:5 and 1.91:1)");
    await new Promise((r) => setTimeout(r, 2e3));
  }
  const pub = await graph(`/${conn.ig_id}/media_publish`, form({ creation_id: c.id, access_token: token }));
  const m = await graph(`/${pub.id}?fields=permalink&access_token=${encodeURIComponent(token)}`).catch(() => ({}));
  return String(m.permalink || `https://www.instagram.com/${conn.ig_username}/`);
}
function littleText(s) {
  return s.split(/(#[\p{L}\p{N}_]+)/u).map(
    (part) => /^#[\p{L}\p{N}_]+$/u.test(part) ? `{hashtag|\\#|${part.slice(1)}}` : part.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`)
  ).join("");
}
async function postLinkedin(admin, conn, text, link, image) {
  const token = await linkedinToken(admin, conn);
  const author = conn.page_id;
  const body = {
    author,
    commentary: littleText(withLink(text, link)).slice(0, 2900),
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false
  };
  if (image) {
    const init = await li("/rest/images?action=initializeUpload", token, { method: "POST", body: JSON.stringify({ initializeUploadRequest: { owner: author } }) });
    const { uploadUrl, image: imageUrn } = init.body.value ?? {};
    const img = await fetch(image);
    if (!img.ok) throw new Error("Could not read the photo");
    const up = await fetch(uploadUrl, { method: "PUT", headers: { Authorization: `Bearer ${token}` }, body: await img.arrayBuffer() });
    if (!up.ok) throw new Error(`LinkedIn: photo upload failed (${up.status})`);
    body.content = { media: { id: imageUrn, altText: text.slice(0, 120) } };
  }
  const { res } = await li("/rest/posts", token, { method: "POST", body: JSON.stringify(body) });
  const urn = res.headers.get("x-restli-id") ?? "";
  return urn ? `https://www.linkedin.com/feed/update/${urn}/` : "https://www.linkedin.com/feed/";
}
async function publishSocial(admin, postId) {
  const { data: post } = await admin.from("social_posts").update({ status: "publishing", updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", postId).in("status", ["draft", "scheduled", "failed", "partial"]).select("*").maybeSingle();
  if (!post) return { ok: false, status: "", results: {}, error: "This post is already published or being published" };
  const { data: conns } = await admin.from("social_connections").select("*").eq("business_id", post.business_id);
  const byPlatform = new Map((conns ?? []).map((c) => [c.platform, c]));
  const results = { ...post.results ?? {} };
  for (const ch of post.channels ?? []) {
    if (results[ch]?.ok) continue;
    const at = (/* @__PURE__ */ new Date()).toISOString();
    const conn = byPlatform.get(platformOf(ch));
    try {
      if (!conn?.page_id) throw new Error(`${ch === "linkedin" ? "LinkedIn" : "Facebook"} is not connected. Connect it in Automate Posting \u2192 Social media.`);
      const url = ch === "facebook" ? await postFacebook(conn, post.text, post.link, post.image_url) : ch === "instagram" ? await postInstagram(conn, post.text, post.image_url) : await postLinkedin(admin, conn, post.text, post.link, post.image_url);
      results[ch] = { ok: true, url, at };
    } catch (e) {
      results[ch] = { ok: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 300), at };
    }
  }
  const chans = post.channels ?? [];
  const good = chans.filter((c) => results[c]?.ok).length;
  const status = good === chans.length && chans.length ? "published" : good ? "partial" : "failed";
  await admin.from("social_posts").update({ status, results, published_at: good ? post.published_at ?? (/* @__PURE__ */ new Date()).toISOString() : post.published_at, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", postId);
  return { ok: good > 0, status, results };
}
async function copyGooglePost(admin, gp) {
  const { data: b } = await admin.from("businesses").select("post_settings").eq("id", gp.business_id).maybeSingle();
  const to = b?.post_settings?.publishTo ?? {};
  const channels = CHANNELS.filter((c) => to[c]);
  if (!channels.length) return;
  const { data: row, error } = await admin.from("social_posts").insert({
    business_id: gp.business_id,
    text: gp.summary ?? "",
    link: gp.cta_type === "CALL" ? "" : gp.cta_url ?? "",
    image_url: gp.image_url ?? "",
    channels,
    status: "scheduled",
    scheduled_for: (/* @__PURE__ */ new Date()).toISOString(),
    source_post_id: gp.id,
    created_by: gp.created_by ?? null
  }).select("id").single();
  if (error || !row) return console.error("social copy", error?.message);
  await publishSocial(admin, row.id);
}
async function publishDueSocial(admin) {
  await admin.from("social_posts").update({ status: "scheduled" }).eq("status", "publishing").lt("updated_at", new Date(Date.now() - 15 * 6e4).toISOString());
  const { data: due } = await admin.from("social_posts").select("id").eq("status", "scheduled").lte("scheduled_for", (/* @__PURE__ */ new Date()).toISOString()).order("scheduled_for").limit(10);
  let ok = 0;
  for (const p of due ?? []) if ((await publishSocial(admin, p.id)).ok) ok++;
  return { due: (due ?? []).length, ok };
}

// supabase/functions/_shared/onboardingRules.ts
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

// supabase/functions/_shared/onboarding.ts
async function contentOpen(admin, businessId) {
  const { data, error } = await admin.from("onboardings").select("finished_at").eq("business_id", businessId).maybeSingle();
  return !!error || !data || !!data.finished_at;
}
var CONTENT_CLOSED = "Finish onboarding first: content can be made after the client\u2019s approval and the launch.";

// supabase/functions/posts/index.ts
var CTA_TYPES = ["LEARN_MORE", "BOOK", "ORDER", "SHOP", "SIGN_UP", "CALL"];
async function groq(w, prompt, maxTokens) {
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  try {
    const res = await aiFetch(w, {
      model,
      temperature: 0.7,
      max_completion_tokens: maxTokens,
      ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
      messages: [{ role: "user", content: prompt }]
    }, 45e3);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 429) throw busyFrom(res, body);
      console.error("groq", res.status, JSON.stringify(body).slice(0, 300));
      return "";
    }
    return String(body?.choices?.[0]?.message?.content ?? "").trim();
  } catch (e) {
    if (e instanceof AiBusy) throw e;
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
var slots = (after, perWeek, count, hour2) => postSlots(after, perWeek, count, hour2);
var perWeekOf = (_s, L) => L.posts.perWeek;
var mixedOf = (_s, L) => L.posts.weekMix === "random";
var planSlots = (businessId, s, L, after, count) => mixedOf(s, L) ? postSlotsMixed(after, count, L.posts.hour, businessId, L.posts.minPerWeek, L.posts.maxPerWeek) : slots(after, perWeekOf(s, L), count, L.posts.hour);
async function context(admin, businessId) {
  const [{ data: b }, { data: audit }, { data: reviews }, profile, logic] = await Promise.all([
    admin.from("businesses").select("id, name, address, website, post_settings").eq("id", businessId).maybeSingle(),
    admin.from("business_audits").select("keywords, report").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("reviews").select("id, author, text, rating").eq("business_id", businessId).gte("rating", 5).neq("text", "").order("review_created_at", { ascending: false }).limit(20),
    loadProfile(admin, businessId),
    loadLogic(admin, businessId)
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
    settings: b.post_settings ?? {},
    logic
  };
}
async function generate(admin, businessId, userId, countIn) {
  if (!await contentOpen(admin, businessId)) throw new Error(CONTENT_CLOSED);
  const ctx = await context(admin, businessId);
  const s = ctx.settings;
  const L = ctx.logic;
  const perWeek = mixedOf(s, L) ? postsThisWeek(businessId, istWeekStart(/* @__PURE__ */ new Date()), L.posts.minPerWeek, L.posts.maxPerWeek) : perWeekOf(s, L);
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
  const reviewSlots = s.reviewPosts !== false && ctx.reviews.length ? new Set([...Array(count).keys()].filter((i) => i % L.posts.reviewEvery === L.posts.reviewEvery - 1)) : /* @__PURE__ */ new Set();
  const picked = [...Array(count).keys()].map((i) => usable[i % usable.length]);
  const kwStart = randomStart();
  const photoSlots = [...Array(count).keys()].filter((i) => !reviewSlots.has(i));
  const briefs = await pickBriefs(admin, businessId, "post", photoSlots.length).catch(() => []);
  const briefAt = new Map(photoSlots.map((slot, k) => [slot, briefs[k] ?? null]));
  const taken = /* @__PURE__ */ new Set();
  const items = picked.map((p, i) => {
    const review = reviewSlots.has(i) ? ctx.reviews[i % ctx.reviews.length] : null;
    const brief = review ? null : briefAt.get(i) ?? null;
    let photo = p;
    const own = brief ? usable.find((u) => !taken.has(u.id) && brief.photoIds.includes(u.id)) : void 0;
    if (own) photo = own;
    else if (brief) {
      const ws = `${brief.service} ${brief.keyword}`.toLowerCase().split(/[^a-z]+/).filter((w2) => w2.length >= 4);
      const match = usable.find((u) => !taken.has(u.id) && ws.some((w2) => `${u.notes?.caption ?? ""} ${(u.notes?.tags ?? []).join(" ")}`.toLowerCase().includes(w2.replace(/(ing|ers|er|s)$/, ""))));
      if (match) photo = match;
    }
    taken.add(photo.id);
    return { i, photo, review, brief, keyword: brief ? "" : rotate(ctx.keywords, kwStart + i)[0] ?? "" };
  });
  const { data: recentRows } = await admin.from("business_posts").select("summary").eq("business_id", businessId).gte("created_at", new Date(Date.now() - 90 * 864e5).toISOString()).order("created_at", { ascending: false }).limit(60);
  const recent = (recentRows ?? []).map((r) => String(r.summary ?? ""));
  const openings = [...new Set(recent.slice(0, 10).map((t) => t.split(/\s+/).slice(0, 4).join(" ")).filter(Boolean))];
  const describe = (it, note = "") => (it.review ? `${it.i + 1}. REVIEW POST \u2014 customer ${String(it.review.author || "a customer").split(" ")[0]} wrote: "${String(it.review.text).replace(/\s+/g, " ").slice(0, 400)}"` : `${it.i + 1}. PHOTO POST \u2014 photo shows: ${it.photo.notes?.caption || "the business"}`) + (it.brief ? `
   ${briefLines(it.brief).replace(/\n/g, "\n   ")}` : it.keyword ? `
   KEYWORD: "${it.keyword}"` : "") + (note ? `
   (${note})` : "");
  const list = items.map((it) => describe(it)).join("\n");
  const mapRules = briefs.length ? `
- Posts with a SERVICE block are written from it: 100 to 200 words. ${BRIEF_RULES.replace(/\n- /g, " ")}${openings.length ? ` Do not start the way these recent posts start: ${openings.map((o) => `"${o}\u2026"`).join(", ")}.` : ""}` : "";
  const makePrompt = (listText, n) => `Write ${n} Google Business Profile posts (updates) for this business.
Business: ${ctx.name}
Category: ${ctx.category || "local business"}
Address: ${ctx.address}
Keywords to use naturally (local SEO): ${ctx.keywords.join(", ") || "(none)"}
${ctx.extra ? ctx.extra + "\n" : ""}
Posts to write, in order:
${listText}

Rules:
- Each post ${L.posts.minWords} to ${L.posts.maxWords} words, 2 or 3 short paragraphs, warm and specific, simple Indian English.
- Start with a short hook line. Mention the business name and the city once.
- Each post with a KEYWORD MUST include it word for word, once, in a natural sentence (not as a tag). Other keywords only if they fit.
- PHOTO POST: about what the photo shows and why it matters to customers. REVIEW POST: thank the customer and share what they liked, quoting at most one short phrase.
- No hashtags, no emojis, no phone numbers, no prices or facts that are not given above. End with one short call-to-action sentence.
- Every post must be different.${mapRules}${extraRules(L.posts.instructions)}
Reply with JSON only: {"posts": ["...", "..."]}`;
  const prompt = makePrompt(list, count);
  const w = { admin, businessId, work: "Google posts" };
  const out = parseJson(await groq(w, prompt, 3500)) ?? {};
  const texts = Array.isArray(out.posts) ? out.posts.map((t) => String(t).trim()) : [];
  if (!texts.some(Boolean)) throw new Error("The AI could not write the posts right now. Try again in a few minutes.");
  const allowedFor = (it) => [it.brief ? briefLines(it.brief) : "", ctx.extra, it.photo.notes?.caption ?? "", ctx.address].join(" ");
  const bad = items.filter((it) => it.brief && texts[it.i] && checkDraft(texts[it.i], allowedFor(it), recent, it.brief.overlap) !== "ok");
  if (bad.length) {
    try {
      const notes2 = bad.map((it) => checkDraft(texts[it.i], allowedFor(it), recent, it.brief.overlap) === "similar" ? "the last draft was too similar to an earlier post: take a new angle and new wording" : "the last draft used a number that was not given: use only the numbers above");
      const again = parseJson(await groq(w, makePrompt(bad.map((it, k) => describe(it, notes2[k])).join("\n"), bad.length), 2500)) ?? {};
      const redo = Array.isArray(again.posts) ? again.posts.map((t) => String(t).trim()) : [];
      bad.forEach((it, k) => {
        const t = redo[k];
        texts[it.i] = t && checkDraft(t, allowedFor(it), recent, it.brief.overlap) !== "invented" ? t : "";
      });
    } catch (e) {
      console.error("posts rewrite", String(e));
      for (const it of bad) if (checkDraft(texts[it.i], allowedFor(it), recent, it.brief.overlap) === "invented") texts[it.i] = "";
    }
  }
  const { data: last } = await admin.from("business_posts").select("scheduled_for").eq("business_id", businessId).neq("kind", "offer").in("status", ["draft", "scheduled"]).order("scheduled_for", { ascending: false }).limit(1).maybeSingle();
  const after = last?.scheduled_for && new Date(last.scheduled_for) > /* @__PURE__ */ new Date() ? new Date(last.scheduled_for) : /* @__PURE__ */ new Date();
  const when = planSlots(businessId, s, L, after, count);
  const style = s.imageStyle ?? "some";
  const ctas = Array.isArray(s.ctas) && s.ctas.length ? s.ctas : ["Call Us Today!"];
  const approval = s.approval ?? "no";
  const ctaType = CTA_TYPES.includes(s.ctaType) ? s.ctaType : "LEARN_MORE";
  const ctaUrl = String(s.ctaUrl || ctx.b.website || "");
  const rows = items.map((it, i) => {
    const branded = style === "all" || style === "some" && i % 2 === 0;
    const status = approval === "yes" || approval === "branded" && branded ? "draft" : "scheduled";
    const fallback = it.review ? `Thank you for the kind words! We're glad you had a good experience at ${ctx.name}. Visit us or get in touch to know more.` : `${it.photo.notes?.caption ? it.photo.notes.caption + ". " : ""}At ${ctx.name}${it.brief ? `, for ${it.brief.service}${it.brief.area ? ` in ${it.brief.area}` : ""}` : it.keyword ? `, your choice for ${it.keyword}` : ""}, we look forward to welcoming you. Get in touch to know more.`;
    return {
      business_id: businessId,
      status,
      kind: it.review ? "review" : "photo",
      summary: (texts[i] || fallback).slice(0, 1450),
      cta_type: ctaType,
      cta_url: ctaType === "CALL" ? "" : it.brief?.cta?.url || ctaUrl,
      // the map row's page when there is one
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
  await admin.from("business_photos").update({ last_used_at: (/* @__PURE__ */ new Date()).toISOString() }).in("id", [...new Set(items.map((it) => it.photo.id))]);
  await recordUses(admin, businessId, "post", items.map((it) => it.brief), (inserted ?? []).map((r) => r.id)).catch((e) => console.error("posts map uses", String(e)));
  return { posts: inserted };
}
var PASSING = /internal error|try again|temporar|unavailable|quota|rate limit|too many|HTTP 5\d\d|HTTP 429|deadline/i;
var triesOf = (error) => Number(String(error ?? "").match(/\(tried (\d+) times\)$/)?.[1] ?? 1);
async function publish(admin, postId) {
  const { data: owner } = await admin.from("business_posts").select("business_id").eq("id", postId).maybeSingle();
  if (owner && !await contentOpen(admin, owner.business_id)) return { ok: false, error: CONTENT_CLOSED };
  const { data: before } = await admin.from("business_posts").select("status, error").eq("id", postId).maybeSingle();
  const { data: claimed } = await admin.from("business_posts").update({ status: "publishing", updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", postId).in("status", ["draft", "scheduled", "failed"]).select("*").maybeSingle();
  if (!claimed) return { ok: false, error: "This post is already published or being published" };
  try {
    const { token, conn } = await accessTokenFor(admin, claimed.business_id);
    if (!conn.account_name || !conn.location_name) throw new Error("Choose which Google business to use in Integrations first.");
    const body = { languageCode: "en", summary: claimed.summary, topicType: "STANDARD" };
    const o = claimed.kind === "offer" ? claimed.offer ?? {} : null;
    if (o) {
      const ymd = (s) => {
        const [y, m, d] = String(s).split("-").map(Number);
        return { year: y, month: m, day: d };
      };
      body.topicType = "OFFER";
      body.event = { title: String(o.title ?? "").slice(0, 58), schedule: { startDate: ymd(o.start), endDate: ymd(o.end) } };
      body.offer = {
        ...o.coupon ? { couponCode: String(o.coupon).slice(0, 58) } : {},
        ...o.url ? { redeemOnlineUrl: String(o.url) } : {},
        ...o.terms ? { termsConditions: String(o.terms).slice(0, 5e3) } : {}
      };
    } else if (claimed.cta_type === "CALL") body.callToAction = { actionType: "CALL" };
    else if (claimed.cta_url) body.callToAction = { actionType: claimed.cta_type || "LEARN_MORE", url: claimed.cta_url };
    if (claimed.image_url) body.media = [{ mediaFormat: "PHOTO", sourceUrl: claimed.image_url }];
    const res = await gbp(token, `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}/localPosts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    await admin.from("business_posts").update({ status: "published", published_at: (/* @__PURE__ */ new Date()).toISOString(), gbp_post_name: res?.name ?? null, gbp_post_url: res?.searchUrl ?? null, error: null, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", postId);
    if (claimed.photo_id) await admin.from("business_photos").update({ status: "posted" }).eq("id", claimed.photo_id);
    await copyGooglePost(admin, claimed).catch((e) => console.error("social copy", String(e)));
    return { ok: true, url: res?.searchUrl ?? null };
  } catch (e) {
    const msg = e instanceof GoogleDisconnected ? "Google Business Profile is not connected. Connect it in Integrations." : e instanceof Error ? e.message : String(e);
    await admin.from("business_posts").update({ status: "failed", error: msg.slice(0, 480) + (before?.status === "failed" ? ` (tried ${triesOf(before.error) + 1} times)` : ""), updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", postId);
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
    const work = recordCron(admin, "posts", async () => {
      await admin.from("business_posts").update({ status: "scheduled" }).eq("status", "publishing").lt("updated_at", new Date(Date.now() - 15 * 6e4).toISOString());
      const { data: autoBiz } = await admin.from("businesses").select("id, post_settings").eq("post_settings->>auto", "true");
      const { data: onb } = await admin.from("onboardings").select("business_id").is("finished_at", null);
      const closed = new Set((onb ?? []).map((o) => o.business_id));
      const autoIds = (autoBiz ?? []).map((b) => b.id).filter((id) => !closed.has(id));
      const { data: due } = autoIds.length ? await admin.from("business_posts").select("id").in("business_id", autoIds).eq("status", "scheduled").lte("scheduled_for", (/* @__PURE__ */ new Date()).toISOString()).order("scheduled_for").limit(10) : { data: [] };
      const { data: again } = autoIds.length ? await admin.from("business_posts").select("id, error").in("business_id", autoIds).eq("status", "failed").lte("updated_at", new Date(Date.now() - 36e5).toISOString()).gte("scheduled_for", new Date(Date.now() - 3 * 864e5).toISOString()).order("scheduled_for").limit(30) : { data: [] };
      const retry = (again ?? []).filter((p) => PASSING.test(String(p.error ?? "")) && triesOf(p.error) < 3).slice(0, 5);
      const results = [];
      for (const p of [...due ?? [], ...retry]) results.push(await publish(admin, p.id).catch((e) => (console.error("publish", p.id, String(e)), { ok: false })));
      const social = await publishDueSocial(admin).catch((e) => ({ error: String(e) }));
      let written = 0;
      let tried = 0;
      const ai = await aiOpen(admin, "text");
      for (const b of autoBiz ?? []) {
        if (tried >= 2 || ai.wait) break;
        if (ai.full.has(b.id) || closed.has(b.id)) continue;
        const ps = b.post_settings ?? {};
        if (ps.lastAutoGen && Date.now() - new Date(ps.lastAutoGen).getTime() < 6 * 36e5) continue;
        const L = await loadLogic(admin, b.id).catch(() => null);
        if (!L) continue;
        const perWeek = perWeekOf(ps, L);
        const { count } = await admin.from("business_posts").select("id", { count: "exact", head: true }).eq("business_id", b.id).neq("kind", "offer").in("status", ["draft", "scheduled"]).gte("scheduled_for", (/* @__PURE__ */ new Date()).toISOString());
        const horizon = Date.now() + L.posts.aheadWeeks * 7 * 864e5;
        const planned = mixedOf(ps, L) ? planSlots(b.id, ps, L, /* @__PURE__ */ new Date(), 7 * L.posts.aheadWeeks).filter((t) => t.getTime() <= horizon).length : perWeek * L.posts.aheadWeeks;
        const need = planned - (count ?? 0);
        if (need < 1) continue;
        const { data: conn } = await admin.from("google_connections").select("location_name").eq("business_id", b.id).maybeSingle();
        if (!conn?.location_name) continue;
        tried++;
        const { data: freshB } = await admin.from("businesses").select("post_settings").eq("id", b.id).maybeSingle();
        await admin.from("businesses").update({ post_settings: { ...freshB?.post_settings ?? ps, lastAutoGen: (/* @__PURE__ */ new Date()).toISOString(), autoError: null } }).eq("id", b.id);
        try {
          const r = await generate(admin, b.id, null, Math.min(need, mixedOf(ps, L) ? L.posts.maxPerWeek : perWeek));
          written += Array.isArray(r?.posts) ? r.posts.length : 0;
        } catch (e) {
          console.error("auto posts", b.id, String(e));
          const why = (e instanceof Error ? e.message : String(e)).slice(0, 200);
          const { data: cur } = await admin.from("businesses").select("post_settings").eq("id", b.id).maybeSingle();
          if (cur) await admin.from("businesses").update({ post_settings: { ...cur.post_settings ?? {}, lastAutoGen: new Date(Date.now() - 5 * 36e5).toISOString(), autoError: why } }).eq("id", b.id);
        }
      }
      return { published: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, written, social };
    });
    const rt = globalThis.EdgeRuntime;
    const logged = work.then((r) => console.log("cron", JSON.stringify(r))).catch((e) => console.error("cron", String(e)));
    if (rt?.waitUntil) {
      rt.waitUntil(logged);
      return json({ started: true }, 202);
    }
    return json(await work);
  }
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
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
    if (input.action === "offer") {
      if (!await isAgency(admin, user.id)) {
        const { data: perm } = await admin.from("user_permissions").select("permissions").eq("user_id", user.id).maybeSingle();
        if ((perm?.permissions ?? {}).automation !== "edit") return json({ error: "Needs Edit access to Automation to write offers" }, 403);
      }
      if (!await contentOpen(admin, businessId)) return json({ error: CONTENT_CLOSED }, 400);
      const o = input.offer ?? {};
      const title = String(o.title ?? "").trim().slice(0, 58);
      const text = String(o.text ?? "").trim().slice(0, 1450);
      const okDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d ?? ""));
      if (!title || !text) return json({ error: "Write the offer title and text" }, 400);
      if (!okDate(o.start) || !okDate(o.end) || String(o.end) < String(o.start)) return json({ error: "Pick the start and end dates" }, 400);
      const at = o.at && !Number.isNaN(Date.parse(o.at)) ? new Date(o.at) : /* @__PURE__ */ new Date();
      const { data: ph } = await admin.from("business_photos").select("id, url").eq("business_id", businessId).neq("source", "gbp").order("last_used_at", { ascending: true, nullsFirst: true }).limit(1).maybeSingle();
      const { data: row, error } = await admin.from("business_posts").insert({
        business_id: businessId,
        status: "scheduled",
        kind: "offer",
        summary: text,
        offer: { title, start: o.start, end: o.end, coupon: String(o.coupon ?? "").trim(), url: String(o.url ?? "").trim(), terms: String(o.terms ?? "").trim() },
        cta_type: "LEARN_MORE",
        cta_url: "",
        photo_id: ph?.id ?? null,
        image_url: ph?.url ?? "",
        scheduled_for: at.toISOString(),
        created_by: user.id
      }).select("*").single();
      if (error) return json({ error: error.message.includes("offer") ? "Run the SQL for offers first (20261217000001_offers.sql)" : error.message }, 500);
      if (ph) await admin.from("business_photos").update({ last_used_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", ph.id);
      if (at.getTime() <= Date.now() + 6e4) {
        const r = await publish(admin, row.id);
        return r.ok ? json({ post: row, published: true, url: r.url }) : json({ error: r.error }, 400);
      }
      return json({ post: row, published: false });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
export {
  slots
};
