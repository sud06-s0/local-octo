// supabase/dashboard/planner/index.ts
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

// supabase/functions/_shared/widgetCheck.ts
async function inspectPage(url, widget, key) {
  let html = "";
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; LocalOcto-WidgetCheck/1.0)", Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(2e4) });
    if (!res.ok) return { status: "unreachable", detail: `The page answered ${res.status}` };
    html = (await res.text()).slice(0, 3e6);
  } catch (e) {
    return { status: "unreachable", detail: e instanceof Error && e.name === "TimeoutError" ? "The page took too long to open" : "The page could not be opened" };
  }
  const tags = [...html.matchAll(/<[a-z][^>]*\bdata-localocto\s*=\s*["']?([a-z]+)["']?[^>]*>/gi)].map((m) => ({
    widget: m[1].toLowerCase() === "page" ? `page:${(/\bdata-page\s*=\s*["']?([a-z0-9/-]+)/i.exec(m[0])?.[1] ?? "").toLowerCase()}` : m[1].toLowerCase(),
    key: (/\bdata-key\s*=\s*["']?([a-f0-9]+)/i.exec(m[0])?.[1] ?? "").toLowerCase()
  }));
  if (tags.some((t) => t.widget === widget && t.key === key)) return { status: "found", detail: null };
  if (tags.some((t) => t.widget === widget)) return { status: "wrong_key", detail: "The widget code on this page has a different business key \u2014 copy the code again from this business" };
  const others = [...new Set(tags.filter((t) => t.key === key).map((t) => t.widget))];
  let detail = others.length ? `Found the ${others.join(", ")} widget on this page, but not this one` : "The widget code is not on this page";
  if (/static\.parastorage\.com|wixstatic\.com|_wixCssImports|wix-warmup-data/i.test(html)) detail += " \u2014 on Wix the code sits in a separate frame: open the page once and it confirms itself when it loads";
  else if (/<div id="(root|__next|app)"><\/div>|__NEXT_DATA__|\/_next\/static\//i.test(html)) detail += " \u2014 this site is built in the browser: open the page once and it confirms itself when it loads";
  return { status: "not_found", detail };
}
async function checkWidget(admin, businessId, widget, url, key) {
  const r = await inspectPage(url, widget, key);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const patch = { business_id: businessId, widget, page_url: url, check_status: r.status, check_detail: r.detail, checked_at: now, updated_at: now };
  if (r.status === "found") patch.found_at = now;
  await admin.from("widget_connections").upsert(patch, { onConflict: "business_id,widget" });
  return r;
}
async function checkWidgetsDaily(admin) {
  const before = new Date(Date.now() - 20 * 36e5).toISOString();
  const { data } = await admin.from("widget_connections").select("business_id, widget, page_url, businesses(public_key)").not("page_url", "is", null).or(`checked_at.is.null,checked_at.lt.${before}`).limit(40);
  let found = 0;
  let notFound = 0;
  for (const row of data ?? []) {
    const key = String(row.businesses?.public_key ?? "");
    if (!key) continue;
    const r = await checkWidget(admin, row.business_id, row.widget, row.page_url, key).catch(() => ({ status: "unreachable" }));
    if (r.status === "found") found++;
    else notFound++;
  }
  return { checked: (data ?? []).length, found, notFound };
}

// supabase/functions/_shared/gbp.ts
var COLORS = ["#9a4dff", "#7b2ff2", "#b06cff", "#5a1fb0", "#8233ea", "#3d1a7a", "#a866ff", "#6b3fa0"];
var STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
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
async function syncReviews(admin, businessId) {
  const { token, conn } = await accessTokenFor(admin, businessId);
  if (!conn.account_name || !conn.location_name) throw new Error("Choose which Google business to use first");
  const base = `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}/reviews`;
  const reviews = [];
  let page = "";
  let average = null;
  let total = null;
  for (let i = 0; i < 40; i++) {
    const body = await gbp(token, `${base}?pageSize=50${page ? `&pageToken=${page}` : ""}`);
    reviews.push(...body.reviews ?? []);
    average = body.averageRating ?? average;
    total = body.totalReviewCount ?? total;
    page = body.nextPageToken ?? "";
    if (!page) break;
  }
  await admin.from("reviews").delete().eq("business_id", businessId).like("google_review_id", "places/%");
  const { data: existing } = await admin.from("reviews").select("google_review_id").eq("business_id", businessId).not("google_review_id", "is", null);
  const known = new Set((existing ?? []).map((r) => r.google_review_id));
  const rows = reviews.filter((r) => r.reviewId && STARS[r.starRating]).map((r, i) => ({
    business_id: businessId,
    google_review_id: r.reviewId,
    author: r.reviewer?.isAnonymous ? "Google user" : r.reviewer?.displayName || "Google user",
    author_photo_url: r.reviewer?.profilePhotoUrl ?? null,
    avatar_color: COLORS[i % COLORS.length],
    rating: STARS[r.starRating],
    text: r.comment ?? "",
    url: "",
    review_created_at: r.createTime ?? (/* @__PURE__ */ new Date()).toISOString(),
    // The reply that is live on Google is the truth
    reply_text: r.reviewReply?.comment ?? null,
    reply_source: r.reviewReply ? "google" : null,
    reply_at: r.reviewReply?.updateTime ?? null
  }));
  const { data: local } = await admin.from("reviews").select("google_review_id, reply_text, reply_source, reply_at").eq("business_id", businessId).in("reply_source", ["draft", "app"]);
  const localMap = new Map((local ?? []).map((d) => [d.google_review_id, d]));
  for (const row of rows) {
    const d = localMap.get(row.google_review_id);
    if (!d) continue;
    if (!row.reply_text && d.reply_source === "draft") Object.assign(row, { reply_text: d.reply_text, reply_source: "draft", reply_at: d.reply_at });
    else if (row.reply_text && d.reply_source === "app" && d.reply_text?.trim() === row.reply_text.trim()) row.reply_source = "app";
  }
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await admin.from("reviews").upsert(rows.slice(i, i + 200), { onConflict: "business_id,google_review_id" });
    if (error) throw new Error(error.message);
  }
  if (!page) {
    const live = new Set(rows.map((r) => r.google_review_id));
    const gone = [...known].filter((id) => id && !live.has(id));
    for (let i = 0; i < gone.length; i += 100) await admin.from("reviews").delete().eq("business_id", businessId).in("google_review_id", gone.slice(i, i + 100));
  }
  const added = known.size ? rows.filter((r) => !known.has(r.google_review_id)).length : 0;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  await admin.from("businesses").update({ google_rating: average, google_review_count: total, google_synced_at: now }).eq("id", businessId);
  await admin.from("google_connections").update({ last_sync_at: now }).eq("business_id", businessId);
  if (added) {
    await admin.from("notifications").insert({
      business_id: businessId,
      type: "new_review",
      title: `${added} new Google review${added > 1 ? "s" : ""}`,
      body: "Synced from your Google Business Profile."
    });
  }
  return { synced: rows.length, added, rating: average, total };
}
async function postReply(admin, businessId, reviewRowId, comment) {
  const { data: review } = await admin.from("reviews").select("id, google_review_id").eq("id", reviewRowId).eq("business_id", businessId).maybeSingle();
  if (!review?.google_review_id || review.google_review_id.startsWith("places/")) throw new Error("Sync reviews from Google first, then reply");
  const { token, conn } = await accessTokenFor(admin, businessId);
  if (!conn.account_name || !conn.location_name) throw new Error("Choose which Google business to use first");
  const res = await gbp(token, `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}/reviews/${review.google_review_id}/reply`, {
    method: "PUT",
    body: JSON.stringify({ comment })
  });
  const at = res.updateTime ?? (/* @__PURE__ */ new Date()).toISOString();
  await admin.from("reviews").update({ reply_text: comment, reply_source: "app", reply_at: at }).eq("id", review.id);
  return { at };
}

// supabase/functions/_shared/onboardingRules.ts
var norm = (s) => s.toLowerCase().normalize("NFKD").replace(/&/g, " and ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
var mins = (t) => {
  const [h, m] = t.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};
var isNearMe = (k) => /\bnear (me|by)\b|\bnearby\b/i.test(k);
var WEEK = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
var byDay = (list, day2) => list.filter((x) => x.day === day2).sort((a, b) => mins(a.open) - mins(b.open));
var dayHours = (list, day2) => byDay(list, day2).map((x) => x.open === "00:00" && x.close === "24:00" ? "Open 24 hours" : `${x.open}\u2013${x.close}`).join(", ") || "Closed";
var dayName = (day2) => day2[0] + day2.slice(1).toLowerCase();
var hoursText = (list) => list.length ? WEEK.map((d) => `${dayName(d)}: ${dayHours(list, d)}`).join("\n") : "No hours";
var sameHours = (a, b) => hoursText(a) === hoursText(b);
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
var phoneKind = (id) => /url_whatsapp$/.test(id) ? "whatsapp" : /url_text_messaging$/.test(id) ? "sms" : null;
function phoneDigits(v) {
  const link = v.match(/(?:wa\.me\/|[?&]phone=|^sms:)\D*([\d\s()-]+)/i);
  const n = (link ? link[1] : v).replace(/\D/g, "");
  if (n.length === 12 && n.startsWith("91")) return n.slice(2);
  if (n.length === 11 && n.startsWith("0")) return n.slice(1);
  return n;
}
function phoneLink(kind, v, current = "") {
  const n = phoneDigits(v);
  if (!n) return v.trim() ? null : "";
  const full = /^[1-9]\d{9}$/.test(n) ? `91${n}` : n.length > 10 && n === phoneDigits(current) ? n : "";
  return full ? kind === "sms" ? `sms:+${full}` : `https://wa.me/${full}` : null;
}

// supabase/functions/_shared/onboarding.ts
var INFO = "https://mybusinessbusinessinformation.googleapis.com/v1";
var MASK = "name,title,categories,serviceItems,regularHours,specialHours,moreHours,websiteUri,storefrontAddress,latlng,serviceArea,profile,phoneNumbers,openInfo,metadata";
async function contentOpen(admin, businessId) {
  const { data, error } = await admin.from("onboardings").select("finished_at").eq("business_id", businessId).maybeSingle();
  return !!error || !data || !!data.finished_at;
}
var CONTENT_CLOSED = "Finish onboarding first: content can be made after the client\u2019s approval and the launch.";
async function pagesNeeded(admin, businessId) {
  const { data, error } = await admin.from("content_map_rows").select("id").eq("business_id", businessId).eq("page_status", "needed");
  return new Set(error ? [] : (data ?? []).map((r) => String(r.id)));
}
async function location(admin, businessId) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    return conn.location_name ? { token, name: String(conn.location_name) } : null;
  } catch (e) {
    if (e instanceof GoogleDisconnected) return null;
    throw e;
  }
}
var readLocation = (loc) => gbp(loc.token, `${INFO}/${loc.name}?readMask=${MASK}`);
var cats = (l) => [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean);
var typesOf = (l) => {
  const m = /* @__PURE__ */ new Map();
  for (const c of cats(l)) for (const t of c.serviceTypes ?? []) if (t.serviceTypeId) m.set(String(t.serviceTypeId), { name: String(t.displayName ?? ""), category: String(c.name) });
  return m;
};
function serviceLabel(x, types) {
  if (x.freeFormServiceItem) return String(x.freeFormServiceItem.label?.displayName ?? "");
  const id = String(x.structuredServiceItem?.serviceTypeId ?? "");
  return types.get(id)?.name ?? id.replace(/^job_type_id:/, "").replace(/_/g, " ");
}
var hm = (t) => `${String(t?.hours ?? 0).padStart(2, "0")}:${String(t?.minutes ?? 0).padStart(2, "0")}`;
function copyOf(l, place = {}) {
  const a = l.storefrontAddress ?? {};
  const types = typesOf(l);
  return {
    title: String(l.title ?? ""),
    categories: cats(l).map((c) => ({ id: String(c.name), name: String(c.displayName ?? "") })),
    services: (l.serviceItems ?? []).map((x) => {
      const id = x.structuredServiceItem?.serviceTypeId ? String(x.structuredServiceItem.serviceTypeId) : null;
      const description = String(x.freeFormServiceItem?.label?.description ?? x.structuredServiceItem?.description ?? "");
      return { label: serviceLabel(x, types), description, serviceTypeId: id, categoryId: id ? types.get(id)?.category ?? "" : String(x.freeFormServiceItem?.category ?? "") };
    }).filter((s) => s.label),
    website: String(l.websiteUri ?? ""),
    description: String(l.profile?.description ?? ""),
    address: [...a.addressLines ?? [], a.sublocality, a.locality, a.postalCode].filter(Boolean).join(", "),
    locality: place.city || String(a.locality ?? ""),
    area: place.area || String(a.sublocality ?? ""),
    pin: String(a.postalCode ?? ""),
    phone: String(l.phoneNumbers?.primaryPhone ?? ""),
    hours: (l.regularHours?.periods ?? []).map((p) => ({ day: String(p.openDay ?? ""), open: hm(p.openTime), close: hm(p.closeTime) === "00:00" ? "24:00" : hm(p.closeTime) })),
    hasHolidayHours: (l.specialHours?.specialHourPeriods ?? []).length > 0,
    lat: place.lat ?? l.latlng?.latitude ?? null,
    lng: place.lng ?? l.latlng?.longitude ?? null
  };
}
async function addTasks(admin, businessId, list) {
  if (!list.length) return;
  const { error } = await admin.from("onboarding_tasks").upsert(
    list.map((t) => ({ business_id: businessId, key: t.key.slice(0, 120), title: t.title.slice(0, 200), detail: (t.detail ?? "").slice(0, 1e3), link: t.link ?? "/business", due_on: new Date(Date.now() + (t.days ?? 0) * 864e5).toISOString().slice(0, 10) })),
    { onConflict: "business_id,key", ignoreDuplicates: true }
  );
  if (error) throw new Error(error.message);
}
async function loadChanges(admin, businessId) {
  const { data } = await admin.from("onboarding_changes").select("id, field, label, old_value, new_value, payload, position, status, reason, sent_at").eq("business_id", businessId).order("position");
  return data ?? [];
}
var sameSet = (a, b) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");
function isLive(r, l, links = []) {
  if (r.field === "name") return String(l.title ?? "") === r.payload.title;
  if (r.field === "hours") return sameHours(copyOf(l).hours, r.payload.hours);
  if (r.field === "categories") {
    const now = cats(l).map((c) => String(c.name));
    const want = r.payload.list.map((c) => String(c.id));
    return now[0] === want[0] && sameSet(now, want);
  }
  if (r.field === "services") {
    const types = typesOf(l);
    const have = new Set((l.serviceItems ?? []).map((x) => norm(serviceLabel(x, types))));
    const ids = new Set((l.serviceItems ?? []).map((x) => String(x.structuredServiceItem?.serviceTypeId ?? "")));
    return r.payload.add.every((a) => have.has(norm(a.label)) || a.serviceTypeId && ids.has(a.serviceTypeId)) && r.payload.remove.every((x) => !have.has(norm(x))) && (r.payload.describe ?? []).every((d) => (l.serviceItems ?? []).some((x) => norm(serviceLabel(x, types)) === norm(d.label) && String(x.freeFormServiceItem?.label?.description ?? x.structuredServiceItem?.description ?? "").trim() === String(d.description).trim().slice(0, 300)));
  }
  if (r.field === "description") return String(l.profile?.description ?? "").trim() === String(r.payload.text).trim();
  if (r.field === "website") return String(l.websiteUri ?? "").replace(/\/$/, "") === String(r.payload.url).replace(/\/$/, "");
  if (r.field === "attributes") {
    const now = new Map(links.map((a) => [String(a.name), a.values?.[0]]));
    return Object.entries(r.payload.values).every(([k, v]) => now.get(k) === v);
  }
  if (r.field === "links") {
    const now = new Map(links.map((a) => [String(a.name), String(a.uriValues?.[0]?.uri ?? "")]));
    return Object.entries(r.payload.values).every(([k, v]) => (now.get(k) ?? "").replace(/\/$/, "") === uriOf(k, v).replace(/\/$/, "") || !!phoneKind(k) && !!v && /^(sms:|https?:\/\/(wa\.me|api\.whatsapp\.com)\/)/i.test(now.get(k) ?? "") && phoneDigits(now.get(k) ?? "") === phoneDigits(v));
  }
  return false;
}
var withHttp = (u) => u && !/^https?:\/\//i.test(u) ? `https://${u}` : u;
var uriOf = (id, v) => {
  const kind = phoneKind(id);
  return kind ? phoneLink(kind, v, v) ?? v : withHttp(v);
};
var toCats = (r) => (r.categories ?? []).map((c) => ({ id: String(c.name), name: String(c.displayName ?? "") })).filter((c) => c.name);
var FORMS = [(q) => `displayName=${q}`, (q) => `displayName="${q}"`];
var form = 0;
var lists = /* @__PURE__ */ new Map();
function allCategories(token, region) {
  const have = lists.get(region);
  if (have) return have;
  const load = (async () => {
    const out = [];
    let page = "";
    for (let i = 0; i < 80; i++) {
      const r = await gbp(token, `${INFO}/categories?regionCode=${region}&languageCode=en&view=BASIC&pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`);
      out.push(...toCats(r));
      page = String(r.nextPageToken ?? "");
      if (!page) break;
    }
    return out;
  })();
  lists.set(region, load);
  load.catch(() => lists.delete(region));
  return load;
}
async function findCategories(token, region, text) {
  const q = text.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();
  if (!q) return [];
  for (; form < FORMS.length; form++) {
    try {
      return toCats(await gbp(token, `${INFO}/categories?regionCode=${region}&languageCode=en&view=BASIC&pageSize=30&filter=${encodeURIComponent(FORMS[form](q))}`));
    } catch (e) {
      if (!/invalid argument/i.test(String(e))) throw e;
    }
  }
  const k = ` ${norm(q)}`;
  return (await allCategories(token, region)).filter((c) => ` ${norm(c.name)}`.includes(k)).slice(0, 30);
}
async function officialCategory(token, region, name) {
  return (await findCategories(token, region, name)).find((c) => norm(c.name) === norm(name)) ?? null;
}
async function send(loc, r, l) {
  const patch = (mask, body) => gbp(loc.token, `${INFO}/${loc.name}?updateMask=${mask}`, { method: "PATCH", body: JSON.stringify(body) });
  if (r.field === "name") await patch("title", { title: r.payload.title });
  if (r.field === "hours") {
    const time = (t) => ({ hours: Number(t.slice(0, 2)), minutes: Number(t.slice(3)) });
    const periods = r.payload.hours.map((x) => ({ openDay: x.day, openTime: time(x.open), closeDay: x.close < x.open ? WEEK[(WEEK.indexOf(x.day) + 1) % 7] : x.day, closeTime: time(x.close) }));
    await patch("regularHours", { regularHours: { periods } });
  }
  if (r.field === "categories") {
    const list = r.payload.list;
    for (const c of list) {
      if (c.id) continue;
      const o = await officialCategory(loc.token, String(l.storefrontAddress?.regionCode ?? "IN"), c.name);
      if (!o) throw new Error(`\u201C${c.name}\u201D is not in Google\u2019s category list`);
      c.id = o.id;
    }
    await patch("categories", { categories: { primaryCategory: { name: list[0].id }, additionalCategories: list.slice(1).map((c) => ({ name: c.id })) } });
  }
  if (r.field === "services") {
    const types = typesOf(l);
    const gone = new Set(r.payload.remove.map(norm));
    const items = (l.serviceItems ?? []).filter((x) => !gone.has(norm(serviceLabel(x, types))));
    const have = new Set(items.map((x) => norm(serviceLabel(x, types))));
    for (const d of r.payload.describe ?? []) {
      const x = items.find((i) => norm(serviceLabel(i, types)) === norm(d.label));
      const description = String(d.description ?? "").trim().slice(0, 300);
      if (x?.freeFormServiceItem) x.freeFormServiceItem.label = { ...x.freeFormServiceItem.label, description };
      else if (x?.structuredServiceItem) x.structuredServiceItem.description = description;
    }
    const catIds = cats(l).map((c) => String(c.name));
    for (const a of r.payload.add) {
      if (have.has(norm(a.label))) continue;
      const d = String(a.description ?? "").trim().slice(0, 300);
      const about = d ? { description: d } : {};
      if (a.serviceTypeId && types.has(a.serviceTypeId)) items.push({ structuredServiceItem: { serviceTypeId: a.serviceTypeId, ...about } });
      else items.push({ freeFormServiceItem: { category: catIds.includes(a.categoryId) ? a.categoryId : catIds[0], label: { displayName: String(a.label).slice(0, 120), ...about, languageCode: "en" } } });
    }
    await patch("serviceItems", { serviceItems: items });
  }
  if (r.field === "description") await patch("profile.description", { profile: { description: r.payload.text } });
  if (r.field === "website") await patch("websiteUri", { websiteUri: r.payload.url });
  if (r.field === "attributes") {
    const values = r.payload.values;
    const names = Object.keys(values).filter((k) => /^attributes\/[a-z0-9_]+$/i.test(k));
    await gbp(loc.token, `${INFO}/${loc.name}/attributes?attributeMask=${encodeURIComponent(names.join(","))}`, {
      method: "PATCH",
      body: JSON.stringify({ name: `${loc.name}/attributes`, attributes: names.map((n) => ({ name: n, valueType: "BOOL", values: [values[n]] })) })
    });
  }
  if (r.field === "links") {
    const values = r.payload.values;
    const names = Object.keys(values).filter((k) => /^attributes\/[a-z0-9_]+$/i.test(k));
    await gbp(loc.token, `${INFO}/${loc.name}/attributes?attributeMask=${encodeURIComponent(names.join(","))}`, {
      method: "PATCH",
      body: JSON.stringify({ name: `${loc.name}/attributes`, attributes: names.filter((n) => values[n]).map((n) => ({ name: n, valueType: "URL", uriValues: [{ uri: uriOf(n, values[n]) }] })) })
    });
  }
}
async function runChanges(admin, businessId) {
  const rows = await loadChanges(admin, businessId);
  if (!rows.some((r) => r.status === "waiting" || r.status === "sent")) return rows;
  const loc = await location(admin, businessId);
  if (!loc) throw new GoogleDisconnected("Google Business Profile is not connected");
  let l = await readLocation(loc);
  const set = async (r, p) => {
    Object.assign(r, p);
    await admin.from("onboarding_changes").update({ ...p, payload: r.payload, checked_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", r.id);
  };
  const reject = async (r, reason) => {
    await set(r, { status: "rejected", reason });
    await addTasks(admin, businessId, [{ key: `rejected:${r.field}`, title: `Google did not accept: ${r.label}`, detail: `Wanted: ${r.new_value}. Kept: ${r.old_value || "as it was"}.${reason ? ` Google\u2019s reason: ${reason}` : ""}`, link: "/setup" }]);
  };
  const linksNow = async () => rows.some((r) => (r.field === "links" || r.field === "attributes") && r.status !== "live") ? (await gbp(loc.token, `${INFO}/${loc.name}/attributes`).catch(() => ({}))).attributes ?? [] : [];
  let links = await linksNow();
  const check = async () => {
    for (const r of rows.filter((x) => x.status === "sent")) {
      const live = isLive(r, l, links);
      if (live && !l.metadata?.hasPendingEdits) await set(r, { status: "live" });
      else if (!live && !l.metadata?.hasPendingEdits && Date.now() - new Date(r.sent_at ?? 0).getTime() > 30 * 6e4) await reject(r, "");
      else await set(r, {});
    }
  };
  await check();
  const name = rows.find((r) => r.field === "name");
  let sent = 0;
  for (const r of rows) {
    if (r.status !== "waiting") continue;
    if (r !== name && name && name.status !== "live" && name.status !== "rejected") continue;
    try {
      if (r.field === "services" && sent) l = await readLocation(loc);
      await send(loc, r, l);
      sent++;
      await set(r, { status: "sent", sent_at: (/* @__PURE__ */ new Date()).toISOString(), reason: "" });
    } catch (e) {
      await reject(r, e instanceof Error ? e.message : String(e));
    }
  }
  if (sent) {
    l = await readLocation(loc);
    links = await linksNow();
    await check();
  }
  return rows;
}
async function pageOpens(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || u.pathname.replace(/\/+$/, "") === "") return false;
    const res = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0 (compatible; LocalOcto/1.0)" }, redirect: "follow", signal: AbortSignal.timeout(12e3) });
    return res.ok && new URL(res.url || url).pathname.replace(/\/+$/, "") !== "";
  } catch {
    return false;
  }
}
async function followUp(admin) {
  const { data: open } = await admin.from("onboarding_changes").select("business_id").in("status", ["waiting", "sent"]).limit(500);
  const ids = [...new Set((open ?? []).map((r) => String(r.business_id)))].slice(0, 15);
  for (const id of ids) await runChanges(admin, id).catch((e) => console.error("onboarding changes", id, String(e)));
  const { data: rows } = await admin.from("content_map_rows").select("id, business_id, keyword, page_url").eq("page_status", "needed").neq("page_url", "").limit(60);
  let opened = 0;
  for (const r of rows ?? []) {
    if (!await pageOpens(String(r.page_url))) continue;
    await admin.from("content_map_rows").update({ page_status: "live", updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", r.id);
    await admin.from("onboarding_tasks").update({ done_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("business_id", r.business_id).eq("key", `page:${r.id}`).is("done_at", null);
    opened++;
  }
  return { checked: ids.length, opened };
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
function activeStyles(L) {
  const st = L.styles;
  const all = STYLES.map((x) => ({ id: x.id, name: x.name, text: String(st[`${x.id}Text`] || x.text) }));
  const on = all.filter((x) => st[x.id] !== "off");
  return on.length ? on : all;
}
function pickStyle(L, avoid = [], id) {
  const list = activeStyles(L);
  const asked = id ? list.find((x) => x.id === id) : void 0;
  if (asked) return asked;
  const fresh = list.filter((x) => !avoid.includes(x.id));
  const from = fresh.length ? fresh : list;
  return from[Math.floor(Math.random() * from.length)];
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
var STOP = /* @__PURE__ */ new Set(["in", "near", "me", "the", "and", "for", "best", "top", "of", "a", "to", "with", "service", "services", "center", "centre", "shop", "company", "your", "our"]);
var words = (s) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w));
var stem = (w) => w.replace(/(ing|ers|er|s)$/, "");
function matchRow(m, text) {
  if (!m || !text.trim()) return null;
  const review = new Set(words(text).map(stem));
  let best = null;
  let bestHits = 0;
  for (const r of m.rows) {
    const areaWords = new Set((r.target_areas ?? []).flatMap(words).map(stem));
    const ws = [...new Set([...words(r.gbp_service), ...words(r.keyword)].map(stem))].filter((w) => !areaWords.has(w) && w.length >= 4);
    const hits = ws.filter((w) => review.has(w)).length;
    if (hits > bestHits) {
      best = r;
      bestHits = hits;
    }
  }
  return best;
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

// supabase/functions/_shared/replyAi.ts
function prompt(business, author, rating, text, keywords, extra = "", mapLine = "", style) {
  return [
    `You write replies to Google reviews for a local business called "${business}".`,
    `Write a reply to this ${rating}-star review by ${author}.`,
    text ? `Review text: """${text.slice(0, 2e3)}"""` : "The review has a rating but no text.",
    style ? `Rules: use the reviewer's first name once, mention the business name once. STYLE \u2014 ${style.name}: ${style.text} (Stay professional, as the business.)` : "Rules: 2-3 sentences, warm and professional, use the reviewer's first name once, mention the business name once.",
    rating <= 3 ? "Apologise sincerely, do not argue or admit legal fault, and invite them to contact the business directly to make it right." : "Thank them specifically for what they mentioned.",
    keywords.length ? rating <= 3 ? `Work in this search phrase once, word for word, naturally and without sounding like an advert: "${keywords[0]}".` : `Work in ${keywords.length > 1 ? "1 or 2 of these search phrases" : "this search phrase"} word for word, naturally: ${keywords.map((k) => `"${k}"`).join(", ")}.` : "",
    mapLine,
    "Do not use hashtags, emojis, placeholders or quotation marks. Do not ask for another review. Reply with the text only.",
    extra
  ].filter(Boolean).join("\n");
}
async function gemini(w, p) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  const model = Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash";
  const res = await aiCall(w, "text", model, () => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ parts: [{ text: p }] }], generationConfig: { temperature: 0.7, maxOutputTokens: 300 } }),
    signal: AbortSignal.timeout(25e3)
  }), (b) => [b?.usageMetadata?.promptTokenCount ?? 0, b?.usageMetadata?.candidatesTokenCount ?? 0]);
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? `Gemini HTTP ${res.status}`);
  return (body?.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? "").join("").trim();
}
async function chat(w, p) {
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  const res = await aiFetch(w, {
    model,
    temperature: 0.7,
    max_completion_tokens: 1024,
    ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
    messages: [{ role: "user", content: p }]
  }, 25e3);
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? `AI HTTP ${res.status}`);
  return String(body?.choices?.[0]?.message?.content ?? "").trim();
}
async function draftReply(admin, review) {
  return (await draftReplyStyled(admin, review)).text;
}
async function draftReplyStyled(admin, review, styleId) {
  const { data: b } = await admin.from("businesses").select("name, ai, last_reply_style").eq("id", review.business_id).maybeSingle();
  const businessName = b?.ai?.nickname || b?.name || "our business";
  const [profile, { data: audit }, logic] = await Promise.all([
    loadProfile(admin, review.business_id),
    admin.from("business_audits").select("keywords").eq("business_id", review.business_id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    loadLogic(admin, review.business_id)
  ]);
  let keywords = rotate(pickKeywords(profile, audit?.keywords, 10), randomStart(), 2);
  const map = await loadMap(admin, review.business_id).catch(() => null);
  const row = map ? matchRow(map, review.text) : null;
  let mapLine = "";
  if (map) {
    keywords = [];
    if (row) {
      const area = (row.target_areas ?? [])[0] ?? "";
      mapLine = `The review is about the business's ${row.gbp_service || row.keyword}. Echo in your own words what they said about it${area ? `; mention ${area} only if it reads naturally` : ""}. Invite them back.`;
    } else mapLine = "Keep it a simple, genuine thank-you (or apology) about what they said.";
  }
  const rules = extraRules(logic.replies.instructions, row ? logic.contentMap.instructions : "");
  const style = pickStyle(logic, [b?.last_reply_style], styleId);
  const p = prompt(businessName, review.author, review.rating, review.text, keywords, trainingLines(profile, ["review_replies"]) + rules, mapLine, style);
  const w = { admin, businessId: review.business_id, work: "Review replies" };
  const provider = (Deno.env.get("AI_PROVIDER") ?? "gemini").toLowerCase();
  const text = Deno.env.get("OPENAI_API_KEY") || provider !== "gemini" ? await chat(w, p) : await gemini(w, p);
  if (!text) throw new Error("Empty reply from AI");
  await admin.from("businesses").update({ last_reply_style: style.id }).eq("id", review.business_id).then(() => null, () => null);
  if (row)
    await recordUses(admin, review.business_id, "reply", [{ row, keyword: row.keyword, service: row.gbp_service || row.keyword, area: "", angle: "review reply", fact: null, proof: null, question: null, cta: null, photoIds: [], rules: "", overlap: 0.6 }], [review.id ?? null]).catch(() => null);
  return { text, style: style.id };
}

// supabase/functions/_shared/plan.ts
var IST_MS = 5.5 * 36e5;
function istDate(t) {
  const x = new Date(t.getTime() + IST_MS);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), dow: x.getUTCDay(), hour: x.getUTCHours() };
}
function istAt(y, m, d, hour2) {
  return new Date(Date.UTC(y, m, d, hour2) - IST_MS);
}

// supabase/functions/_shared/groq.ts
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function groqText(w, prompt2, maxTokens, o = {}) {
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  let max = maxTokens;
  for (let n = 0; ; n++) {
    const res = await aiFetch(w, {
      model,
      temperature: o.temperature ?? 0.6,
      max_completion_tokens: max,
      ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
      ...o.json ? { response_format: { type: "json_object" } } : {},
      messages: [{ role: "user", content: prompt2 }]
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
async function groqJson(w, prompt2, maxTokens, o = {}) {
  const raw = await groqText(w, prompt2, maxTokens, { json: true, ...o });
  const s = raw.indexOf("{");
  const e = raw.lastIndexOf("}");
  if (s < 0 || e <= s) throw new Error("AI returned no content");
  return JSON.parse(raw.slice(s, e + 1));
}
var waitReply = (e, phases) => phases && e instanceof AiBusy && !e.daily && e.wait <= 180 ? { wait: e.wait } : null;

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
var SMALL = "(?: (?:in|at|for|of|the|a|and|to|near))?";
function missingKeywords(text, keywords) {
  const t = ` ${norm(text)} `;
  return keywords.filter((k) => {
    const w = norm(k).split(" ").filter(Boolean);
    return w.length > 0 && !new RegExp(` ${w.join(`${SMALL} `)}s? `, "u").test(t);
  });
}

// supabase/functions/_shared/blog.ts
var INFO2 = "https://mybusinessbusinessinformation.googleapis.com/v1";
var DAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
var slugify = (s) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s-]/g, "").trim().replace(/[\s-]+/g, "-").slice(0, 80).replace(/-+$/, "") || "article";
async function gbpFacts(admin, businessId, audit) {
  const lines = [];
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (conn.location_name) {
      const l = await gbp(token, `${INFO2}/${conn.location_name}?readMask=title,categories,serviceItems,profile,phoneNumbers,regularHours,serviceArea,websiteUri,storefrontAddress`);
      const cats2 = [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean);
      const typeNames = /* @__PURE__ */ new Map();
      for (const c of cats2) for (const t of c?.serviceTypes ?? []) if (t.serviceTypeId) typeNames.set(t.serviceTypeId, t.displayName);
      const services = (l.serviceItems ?? []).map((s) => s.freeFormServiceItem ? String(s.freeFormServiceItem.label?.displayName ?? "") : String(typeNames.get(s.structuredServiceItem?.serviceTypeId ?? "") ?? "")).filter(Boolean);
      if (cats2.length) lines.push(`Google categories: ${cats2.map((c) => c.displayName).filter(Boolean).join(", ")}`);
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
  const prompt2 = [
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
  let j = await ask(prompt2, opts.until);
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

// supabase/functions/_shared/social.ts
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
var form2 = (o) => ({ method: "POST", body: new URLSearchParams(o) });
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
    const r2 = await graph(`/${conn.page_id}/photos`, form2({ url: image, message: withLink(text, link), access_token: token }));
    return `https://www.facebook.com/${r2.post_id || r2.id}`;
  }
  const r = await graph(`/${conn.page_id}/feed`, form2({ message: text.trim(), ...link ? { link } : {}, access_token: token }));
  return `https://www.facebook.com/${r.id}`;
}
async function postInstagram(conn, text, image) {
  if (!conn.ig_id) throw new Error("No Instagram professional account is linked to this Facebook Page");
  if (!image) throw new Error("Instagram posts need a photo");
  const token = conn.page_token;
  const c = await graph(`/${conn.ig_id}/media`, form2({ image_url: image, caption: text.trim().slice(0, 2200), access_token: token }));
  for (let i = 0; i < 10; i++) {
    const s = await graph(`/${c.id}?fields=status_code&access_token=${encodeURIComponent(token)}`).catch(() => ({}));
    if (s.status_code === "FINISHED") break;
    if (s.status_code === "ERROR" || s.status_code === "EXPIRED") throw new Error("Instagram could not use this photo (it needs a JPEG between 4:5 and 1.91:1)");
    await new Promise((r) => setTimeout(r, 2e3));
  }
  const pub = await graph(`/${conn.ig_id}/media_publish`, form2({ creation_id: c.id, access_token: token }));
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
async function publishDueSocial(admin) {
  await admin.from("social_posts").update({ status: "scheduled" }).eq("status", "publishing").lt("updated_at", new Date(Date.now() - 15 * 6e4).toISOString());
  const { data: due } = await admin.from("social_posts").select("id").eq("status", "scheduled").lte("scheduled_for", (/* @__PURE__ */ new Date()).toISOString()).order("scheduled_for").limit(10);
  let ok = 0;
  for (const p of due ?? []) if ((await publishSocial(admin, p.id)).ok) ok++;
  return { due: (due ?? []).length, ok };
}

// supabase/functions/planner/index.ts
var DAY2 = 864e5;
var MAX_REPLIES_PER_RUN = 10;
var groq = (w, prompt2, maxTokens) => groqText(w, prompt2, maxTokens, { temperature: 0.7, until: Date.now() + 65e3 });
async function autoReplies(admin) {
  const { data: biz } = await admin.from("businesses").select("id, optimize").eq("ai->>autoPostPositive", "true").limit(300);
  let posted = 0;
  for (const b of biz ?? []) {
    if (posted >= MAX_REPLIES_PER_RUN * 3) break;
    try {
      await syncReviews(admin, b.id);
    } catch (e) {
      console.error("planner sync", b.id, String(e));
      continue;
    }
    const ignored = new Set(b.optimize?.ignoredReplies ?? []);
    const lookback = (await loadLogic(admin, b.id)).replies.lookbackDays;
    const { data: rows } = await admin.from("reviews").select("id, business_id, author, rating, text, reply_text, reply_source, google_review_id").eq("business_id", b.id).or("reply_text.is.null,reply_source.eq.draft").gte("review_created_at", new Date(Date.now() - lookback * DAY2).toISOString()).order("review_created_at", { ascending: true }).limit(MAX_REPLIES_PER_RUN);
    for (const r of rows ?? []) {
      if (ignored.has(r.id) || !r.google_review_id || String(r.google_review_id).startsWith("places/")) continue;
      try {
        let text = r.reply_source === "draft" ? String(r.reply_text ?? "") : "";
        if (!text) {
          text = await draftReply(admin, r);
          await admin.from("reviews").update({ reply_text: text, reply_source: "draft" }).eq("id", r.id);
        }
        await postReply(admin, b.id, r.id, text);
        posted++;
      } catch (e) {
        console.error("planner reply", r.id, String(e));
        if (e instanceof AiBusy && e.daily) break;
      }
    }
  }
  return posted;
}
async function weeklyFaqs(admin) {
  const now = istDate(/* @__PURE__ */ new Date());
  const { data: biz } = await admin.from("businesses").select("id, name, address").eq("widget_settings->>autoFaq", "true").limit(300);
  let added = 0;
  for (const b of biz ?? []) {
    if (added >= 10) break;
    if (!await contentOpen(admin, b.id)) continue;
    const F = (await loadLogic(admin, b.id)).faq;
    if (now.dow !== F.weekday || now.hour < F.hour) continue;
    const { data: faqs } = await admin.from("faqs").select("question, position, created_at").eq("business_id", b.id).order("position", { ascending: true }).limit(200);
    const list = faqs ?? [];
    if (list.some((f) => Date.now() - new Date(f.created_at).getTime() < F.minGapDays * DAY2)) continue;
    try {
      const [profile, { data: audit }] = await Promise.all([
        loadProfile(admin, b.id),
        admin.from("business_audits").select("keywords, report").eq("business_id", b.id).order("created_at", { ascending: false }).limit(1).maybeSingle()
      ]);
      const keywords = pickKeywords(profile, audit?.keywords ?? null, 10);
      const category = String(audit?.report?.business?.category ?? "");
      const onSite = new Set(list.map((f) => String(f.question).trim().toLowerCase()));
      const brief = (await pickBriefs(admin, b.id, "faq", 1).catch(() => []))[0] ?? null;
      if (brief) {
        const map = await loadMap(admin, b.id);
        const answered = (map?.items ?? []).filter((i) => i.row_id === brief.row.id && i.kind === "question" && i.answer.trim() && !onSite.has(i.text.trim().toLowerCase()));
        const q = answered.find((i) => i.id === brief.question?.id) ?? answered[0] ?? null;
        const facts = (map?.items ?? []).filter((i) => i.row_id === brief.row.id && i.kind === "fact").map((i) => i.text);
        let question2 = "";
        let answer2 = "";
        if (q) {
          question2 = q.text.trim();
          const raw2 = await groq(
            { admin, businessId: b.id, work: "Website FAQs" },
            [
              `Tidy up this answer for the FAQ on the website of "${b.name}" into 2\u20134 clear sentences. Keep every detail; add nothing that is not here.`,
              `Question: ${q.text}`,
              `Answer from the business: ${q.answer}`,
              facts.length ? `Other true facts you may use: ${facts.join(" | ")}` : "",
              brief.area ? `Mention ${brief.area} only if it fits naturally.` : "",
              extraRules(F.instructions).trim(),
              'No markdown. Reply with JSON only: {"answer": "..."}'
            ].filter(Boolean).join("\n"),
            600
          ).catch(() => "");
          const tidy = (() => {
            try {
              return String(JSON.parse(raw2.slice(raw2.indexOf("{"), raw2.lastIndexOf("}") + 1)).answer ?? "").trim();
            } catch {
              return "";
            }
          })();
          answer2 = tidy && checkDraft(tidy, `${q.answer} ${facts.join(" ")}`, []) === "ok" ? tidy : q.answer.trim();
        } else {
          const raw2 = await groq(
            { admin, businessId: b.id, work: "Website FAQs" },
            [
              `Write ONE new FAQ for the website of "${b.name}"${category ? ` (${category})` : ""}, ${b.address ?? ""}.`,
              trainingLines(profile, ["faqs"]),
              `Already on the site (do not repeat or rephrase): ${list.map((f) => f.question).join(" | ") || "(none)"}`,
              briefLines(brief),
              facts.length ? `True facts about this service (use only these): ${facts.join(" | ")}` : 'No facts are given: do not state prices, timings or numbers \u2014 say "contact us for details" instead.',
              `A question real customers ask before choosing this business for ${brief.service}; a direct answer in 2\u20134 sentences. Mention the service once and ${brief.area || "the area"} once where natural.`,
              extraRules(F.instructions).trim(),
              'No markdown. Reply with JSON only: {"question": "...", "answer": "..."}'
            ].filter(Boolean).join("\n"),
            700
          );
          const j2 = JSON.parse(raw2.slice(raw2.indexOf("{"), raw2.lastIndexOf("}") + 1));
          question2 = String(j2.question ?? "").trim();
          answer2 = String(j2.answer ?? "").trim();
          if (answer2 && checkDraft(answer2, `${facts.join(" ")} ${b.address ?? ""}`, []) === "invented") answer2 = "";
        }
        if (question2 && answer2) {
          const position2 = list.length ? Math.max(...list.map((f) => Number(f.position) || 0)) + 1 : 0;
          const { data: row, error: error2 } = await admin.from("faqs").insert({ business_id: b.id, question: question2.slice(0, 300), answer: answer2.slice(0, 2e3), position: position2 }).select("id").single();
          if (error2) throw new Error(error2.message);
          await recordUses(admin, b.id, "faq", [{ ...brief, question: q }], [row?.id ?? null]);
          added++;
          continue;
        }
      }
      const focus = keywords.length ? keywords[list.length % keywords.length] : "";
      const raw = await groq(
        { admin, businessId: b.id, work: "Website FAQs" },
        [
          `Write ONE new FAQ for the website of "${b.name}"${category ? ` (${category})` : ""}, ${b.address ?? ""}.`,
          trainingLines(profile, ["faqs"]),
          `Already on the site (do not repeat or rephrase): ${list.map((f) => f.question).join(" | ") || "(none)"}`,
          focus ? `The FAQ must contain this search phrase word for word, in the question or the answer: "${focus}".` : "",
          'A question real customers ask before choosing this kind of business here; a helpful, factual answer in 2\u20133 sentences. No prices or promises that are not given above (say "contact us for details" instead). No markdown.',
          extraRules(F.instructions).trim(),
          'Reply with JSON only: {"question": "...", "answer": "..."}'
        ].filter(Boolean).join("\n"),
        700
      );
      const j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
      const question = String(j.question ?? "").trim().slice(0, 300);
      const answer = String(j.answer ?? "").trim().slice(0, 2e3);
      if (!question || !answer) continue;
      const position = list.length ? Math.max(...list.map((f) => Number(f.position) || 0)) + 1 : 0;
      const { error } = await admin.from("faqs").insert({ business_id: b.id, question, answer, position });
      if (error) throw new Error(error.message);
      added++;
    } catch (e) {
      console.error("planner faq", b.id, String(e));
    }
  }
  return added;
}
async function dailySync(admin) {
  const { data } = await admin.from("google_connections").select("business_id, last_sync_at").not("location_name", "is", null).or(`last_sync_at.is.null,last_sync_at.lt.${new Date(Date.now() - 20 * 36e5).toISOString()}`).order("last_sync_at", { ascending: true, nullsFirst: true }).limit(20);
  let synced = 0;
  for (const c of data ?? []) {
    if (synced >= 5) break;
    try {
      await syncReviews(admin, c.business_id);
      synced++;
    } catch (e) {
      console.error("planner daily sync", c.business_id, String(e));
    }
  }
  return synced;
}
async function blogPosts(admin) {
  const now = /* @__PURE__ */ new Date();
  const { data: biz } = await admin.from("businesses").select("id").eq("widget_settings->>autoBlog", "true").limit(300);
  let written = 0;
  for (const b of biz ?? []) {
    if (written >= 3) break;
    const B = (await loadLogic(admin, b.id)).blog;
    const slot = [0, 1, 2, 3].map((back) => istDate(new Date(now.getTime() - back * DAY2))).filter((x) => x.d === B.day1 || x.d === B.day2).map((x) => istAt(x.y, x.m, x.d, B.hour)).find((at) => at <= now);
    if (!slot) continue;
    const { count } = await admin.from("blog_posts").select("id", { count: "exact", head: true }).eq("business_id", b.id).gte("created_at", istAt(istDate(slot).y, istDate(slot).m, istDate(slot).d, 0).toISOString());
    if (count) continue;
    if (!await contentOpen(admin, b.id)) continue;
    const waits = await pagesNeeded(admin, b.id);
    if (waits.size) {
      const { count: rows } = await admin.from("content_map_rows").select("id", { count: "exact", head: true }).eq("business_id", b.id);
      if (waits.size >= (rows ?? 0)) continue;
    }
    try {
      await writeBlogPost(admin, b.id, true, { until: Date.now() + 65e3 });
      written++;
    } catch (e) {
      console.error("planner blog", b.id, String(e));
    }
  }
  return written;
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin0 = adminClient();
  if (req.headers.get("authorization")) {
    const input = await req.clone().json().catch(() => ({}));
    if (input.action === "blog") {
      const user = await getUser(req, admin0);
      if (!user) return json({ error: "Sign in again" }, 401);
      if (!input.businessId || !await isMember(admin0, user.id, input.businessId)) return json({ error: "Not allowed" }, 403);
      try {
        return json({ post: await writeBlogPost(admin0, input.businessId, false, { until: input.phases ? void 0 : Date.now() + 6e4 }) });
      } catch (e) {
        const wait = waitReply(e, input.phases);
        if (wait) return json(wait);
        return json({ error: e instanceof Error ? e.message : String(e) }, 500);
      }
    }
  }
  const given = req.headers.get("x-cron-secret") ?? new URL(req.url).searchParams.get("secret") ?? "";
  const secret = Deno.env.get("CRON_SECRET") ?? "";
  if (!secret || !safeEqual(given, secret)) return json({ error: "Not allowed" }, 401);
  const work = recordCron(admin0, "planner", async () => {
    const admin = admin0;
    const replies = await autoReplies(admin).catch((e) => (console.error("planner replies", String(e)), 0));
    const faqs = await weeklyFaqs(admin).catch((e) => (console.error("planner faqs", String(e)), 0));
    const blog = await blogPosts(admin).catch((e) => (console.error("planner blog", String(e)), 0));
    const synced = await dailySync(admin).catch((e) => (console.error("planner daily sync", String(e)), 0));
    const social = await publishDueSocial(admin).catch((e) => (console.error("planner social", String(e)), null));
    const widgets = await checkWidgetsDaily(admin0).catch((e) => ({ error: String(e) }));
    const onboarding = await followUp(admin0).catch((e) => ({ error: String(e) }));
    await fetch(`${functionsUrl()}/site`, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-secret": Deno.env.get("CRON_SECRET") ?? "" }, body: "{}", signal: AbortSignal.timeout(2e4) }).catch((e) => console.error("planner site", String(e)));
    const websites = await fetch(`${functionsUrl()}/hosting`, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-secret": Deno.env.get("CRON_SECRET") ?? "" }, body: JSON.stringify({ action: "live-sync" }), signal: AbortSignal.timeout(2e4) }).then((r) => r.status).catch((e) => ({ error: String(e) }));
    const ops = await fetch(`${functionsUrl()}/ops`, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-secret": Deno.env.get("CRON_SECRET") ?? "" }, body: JSON.stringify({ action: "cron" }), signal: AbortSignal.timeout(2e4) }).then((r) => r.status).catch((e) => ({ error: String(e) }));
    return { replies, faqs, blog, synced, social, widgets, onboarding, websites, ops };
  });
  const rt = globalThis.EdgeRuntime;
  const logged = work.then((r) => console.log("cron", JSON.stringify(r))).catch((e) => console.error("cron", String(e)));
  if (rt?.waitUntil) {
    rt.waitUntil(logged);
    return json({ started: true }, 202);
  }
  return json(await work);
});
