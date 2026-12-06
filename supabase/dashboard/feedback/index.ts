// supabase/dashboard/feedback/index.ts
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

// supabase/functions/feedback/index.ts
var LABEL = { 5: "Happy", 4: "Good", 2: "Bad", 1: "Worse" };
var MAX_PHOTO = 5 * 1024 * 1024;
var FALLBACK_LIKES = ["service", "staff", "quality", "value", "atmosphere"];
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
        temperature: 0.8,
        max_completion_tokens: maxTokens,
        ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
        messages: [{ role: "user", content: prompt }]
      }),
      signal: AbortSignal.timeout(2e4)
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error("feedback groq", res.status, JSON.stringify(body).slice(0, 300));
      return "";
    }
    return String(body?.choices?.[0]?.message?.content ?? "").trim();
  } catch (e) {
    console.error("feedback groq", String(e));
    return "";
  }
}
async function likesFor(admin, businessId) {
  const { data } = await admin.from("businesses").select("name, address, review_likes").eq("id", businessId).maybeSingle();
  const saved = data?.review_likes ?? [];
  if (saved.length) return saved;
  const profile = await loadProfile(admin, businessId);
  const out = await groq(
    [
      `Business: "${data?.name ?? ""}"${data?.address ? `, ${data.address}` : ""}.`,
      profile.keywords.length ? `What it is known for: ${profile.keywords.join(", ")}` : "",
      'List the 5 things happy customers of this kind of business most often praise, for buttons under "What did you like the most?".',
      'Each one 1 or 2 lowercase words (like "staff", "cleanliness", "value for money"). Reply with a JSON array of 5 strings only.'
    ].filter(Boolean).join("\n"),
    400
  );
  let likes = [];
  try {
    const arr = JSON.parse(out.slice(out.indexOf("["), out.lastIndexOf("]") + 1));
    if (Array.isArray(arr)) likes = arr.map((x) => String(x).trim().toLowerCase().slice(0, 30)).filter(Boolean).slice(0, 5);
  } catch {
  }
  if (likes.length < 3) return FALLBACK_LIKES;
  await admin.from("businesses").update({ review_likes: likes }).eq("id", businessId);
  return likes;
}
async function draftReview(admin, businessId, name, rating, liked) {
  const { data } = await admin.from("businesses").select("address").eq("id", businessId).maybeSingle();
  const profile = await loadProfile(admin, businessId);
  const keywords = pickKeywords(profile, null, 3);
  const text = await groq(
    [
      `Write a short Google review, as the customer, for "${name}"${data?.address ? ` (${data.address})` : ""}.`,
      `They rated it ${rating === 5 ? "Excellent" : "Good"}${liked.length ? ` and liked most: ${liked.join(", ")}` : ""}.`,
      keywords.length ? `If it fits naturally, mention one of: ${keywords.join(", ")}. Don't force it.` : "",
      profile.cities.length ? `The area can be mentioned once if natural: ${profile.cities[0]}.` : "",
      rating === 5 ? "Warm and genuine, not over the top." : "Positive but calm, like a satisfied regular.",
      "2 or 3 sentences, first person, simple everyday English. Mention the business name once.",
      "Do not invent details (names, prices, dates, services not given). No emojis, hashtags, star ratings or quotation marks. Reply with the review text only."
    ].filter(Boolean).join("\n"),
    600
  );
  return text.replace(/^["']|["']$/g, "").trim();
}
async function findTarget(admin, t, b) {
  if (/^[a-f0-9]{8,64}$/.test(t)) {
    const { data } = await admin.from("contacts").select("id, business_id, first_name, businesses(name, review_link)").eq("token", t).maybeSingle();
    const biz = data?.businesses;
    if (data && biz) return { businessId: data.business_id, contactId: data.id, firstName: data.first_name, name: biz.name, reviewLink: biz.review_link };
  }
  if (/^[a-f0-9]{8,64}$/.test(b)) {
    const { data } = await admin.from("businesses").select("id, name, review_link").eq("public_key", b).maybeSingle();
    if (data) return { businessId: data.id, contactId: null, firstName: "", name: data.name, reviewLink: data.review_link };
  }
  return null;
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin = adminClient();
  if (req.method === "GET") {
    const q = new URL(req.url).searchParams;
    const target2 = await findTarget(admin, q.get("t") ?? "", q.get("b") ?? "");
    if (!target2) return json({ error: "This review link is not valid" }, 404);
    const { data: biz } = await admin.from("businesses").select("post_settings, video_settings").eq("id", target2.businessId).maybeSingle();
    const logo = (s) => String(s?.logoUrl ?? "");
    const logoUrl = logo(biz?.post_settings) || logo(biz?.video_settings);
    return json({ businessName: target2.name, firstName: target2.firstName, knownContact: !!target2.contactId, logoUrl: /^https:\/\//.test(logoUrl) ? logoUrl : null });
  }
  if (req.method !== "POST") return json({ error: "Use GET or POST" }, 405);
  const input = await req.json().catch(() => ({}));
  const target = await findTarget(admin, input.t ?? "", input.b ?? "");
  if (!target) return json({ error: "This review link is not valid" }, 404);
  if (input.action === "likes") return json({ likes: await likesFor(admin, target.businessId) });
  if (input.action === "draft") {
    const liked = (Array.isArray(input.likes) ? input.likes : []).map((x) => String(x).trim().slice(0, 30)).filter(Boolean).slice(0, 6);
    const text2 = await draftReview(admin, target.businessId, target.name, Number(input.rating) === 4 ? 4 : 5, liked);
    if (!text2) return json({ error: "Could not write a draft right now. You can type your own." }, 502);
    return json({ text: text2 });
  }
  const rating = Number(input.rating);
  if (!LABEL[rating]) return json({ error: "Pick one of the faces" }, 400);
  const positive = rating >= 4;
  const text = String(input.text ?? "").trim().slice(0, 4e3);
  const clean = (v, max) => String(v ?? "").trim().slice(0, max);
  const customerName = clean(input.name, 120);
  const customerEmail = target.contactId ? "" : clean(input.email, 200);
  const customerPhone = target.contactId ? "" : clean(input.phone, 30);
  if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) return json({ error: "Please check the email address" }, 400);
  let photoUrl = null;
  if (input.photo) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(input.photo);
    if (!m) return json({ error: "Photo must be a JPG, PNG or WebP image" }, 400);
    const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
    if (bytes.length > MAX_PHOTO) return json({ error: "Photo is too large (5 MB max)" }, 400);
    const ext = m[1] === "image/png" ? "png" : m[1] === "image/webp" ? "webp" : "jpg";
    try {
      photoUrl = (await putFile(admin, `${target.businessId}/feedback/${crypto.randomUUID()}.${ext}`, bytes, m[1])).url;
    } catch (e) {
      console.error("feedback photo", String(e));
      return json({ error: "Could not save the photo" }, 500);
    }
  }
  const { error } = await admin.from("review_feedback").insert({
    business_id: target.businessId,
    contact_id: target.contactId,
    rating,
    text,
    photo_url: photoUrl,
    customer_name: customerName,
    customer_email: customerEmail,
    customer_phone: customerPhone
  });
  if (error) return json({ error: error.message }, 500);
  await admin.from("notifications").insert({
    business_id: target.businessId,
    type: positive ? "new_review" : "low_rating",
    title: `Review page: ${LABEL[rating]}`,
    body: `${target.firstName || customerName || "A customer"} picked ${LABEL[rating]}${text ? `: "${text.slice(0, 120)}"` : ""}`
  });
  return json({ ok: true, reviewLink: positive ? target.reviewLink || null : null });
});
