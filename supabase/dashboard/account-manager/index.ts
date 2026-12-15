// supabase/dashboard/account-manager/index.ts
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

// supabase/functions/account-manager/index.ts
var DAY = 864e5;
var WEEK = 7 * DAY;
var APP = () => (Deno.env.get("APP_URL") || "https://review.localocto.com").replace(/\/+$/, "");
var esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
var emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
var uniq = (xs) => [...new Set(xs.map((x) => x.trim().toLowerCase()).filter(emailOk))];
var alertTo = (am, a) => uniq(a?.to === "people" ? a.emails ?? [] : [am.me ?? ""]);
var pick = (mode, me, others) => uniq(mode === "me" ? [me ?? ""] : mode === "other" ? others : mode === "both" ? [me ?? "", ...others] : []);
function html(business, title, lines, button) {
  return `<!DOCTYPE html><html><body style="margin:0;background:#f6f5fa;font-family:Arial,Helvetica,sans-serif;color:#1f1b2e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f5fa;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:16px">
<tr><td style="padding:28px 28px 6px;font-size:13px;color:#7c3aed;font-weight:700">${esc(business)}</td></tr>
<tr><td style="padding:0 28px 8px;font-size:20px;font-weight:700">${esc(title)}</td></tr>
<tr><td style="padding:8px 28px 8px;font-size:15px;line-height:1.6">${lines.map((l) => `<p style="margin:0 0 10px">${esc(l)}</p>`).join("")}</td></tr>
${button ? `<tr><td align="center" style="padding:10px 28px 30px"><a href="${esc(button.url)}" style="display:inline-block;background:#7c3aed;color:#fff;text-decoration:none;font-weight:700;padding:13px 28px;border-radius:10px">${esc(button.label)}</a></td></tr>` : ""}
<tr><td style="padding:0 28px 24px;font-size:12px;color:#8a8597">Sent by your Local Octo account manager. Change these emails in Automation \u2192 Account Manager.</td></tr>
</table></td></tr></table></body></html>`;
}
async function mail(to, business, subject, title, lines, button, replyTo) {
  const user = Deno.env.get("GMAIL_USER") ?? "";
  const pass = (Deno.env.get("GMAIL_APP_PASSWORD") ?? "").replace(/\s/g, "");
  if (!user || !pass) throw new Error("GMAIL_USER / GMAIL_APP_PASSWORD are not set");
  const text = [title, "", ...lines, button ? `
${button.label}: ${button.url}` : ""].join("\n");
  const out = [];
  for (const t of to) {
    const r = await sendGmail({ user, pass, from: Deno.env.get("GMAIL_FROM") || void 0 }, { to: t, fromName: "Local Octo", subject: `${subject} \xB7 ${business}`, text, html: html(business, title, lines, button), replyTo });
    if (!r.ok) console.error("account-manager email", t, r.error);
    else out.push(t);
  }
  return out;
}
async function profileSnapshot(admin, businessId) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (!conn.location_name) return null;
    const l = await gbp(token, `https://mybusinessbusinessinformation.googleapis.com/v1/${conn.location_name}?readMask=title,phoneNumbers,websiteUri,profile,regularHours,categories`);
    const hours = (l.regularHours?.periods ?? []).map((p) => `${p.openDay} ${p.openTime?.hours ?? 0}:${String(p.openTime?.minutes ?? 0).padStart(2, "0")}-${p.closeTime?.hours ?? 0}:${String(p.closeTime?.minutes ?? 0).padStart(2, "0")}`).join(", ");
    return {
      Name: String(l.title ?? ""),
      Phone: String(l.phoneNumbers?.primaryPhone ?? ""),
      Website: String(l.websiteUri ?? ""),
      Description: String(l.profile?.description ?? ""),
      Hours: hours,
      Category: String(l.categories?.primaryCategory?.displayName ?? "")
    };
  } catch (e) {
    console.error("account-manager profile", businessId, String(e));
    return null;
  }
}
async function performance30(admin, businessId) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (!conn.location_name) return null;
    const end = new Date(Date.now() - 2 * DAY);
    const start = new Date(end.getTime() - 29 * DAY);
    const q = new URLSearchParams({
      "dailyRange.startDate.year": String(start.getUTCFullYear()),
      "dailyRange.startDate.month": String(start.getUTCMonth() + 1),
      "dailyRange.startDate.day": String(start.getUTCDate()),
      "dailyRange.endDate.year": String(end.getUTCFullYear()),
      "dailyRange.endDate.month": String(end.getUTCMonth() + 1),
      "dailyRange.endDate.day": String(end.getUTCDate())
    });
    for (const m of ["CALL_CLICKS", "WEBSITE_CLICKS", "BUSINESS_DIRECTION_REQUESTS", "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH", "BUSINESS_IMPRESSIONS_MOBILE_SEARCH", "BUSINESS_IMPRESSIONS_DESKTOP_MAPS", "BUSINESS_IMPRESSIONS_MOBILE_MAPS"])
      q.append("dailyMetrics", m);
    const body = await gbp(token, `https://businessprofileperformance.googleapis.com/v1/${conn.location_name}:fetchMultiDailyMetricsTimeSeries?${q}`);
    const t = { calls: 0, website: 0, directions: 0, views: 0 };
    for (const g of body?.multiDailyMetricTimeSeries ?? [])
      for (const series of g?.dailyMetricTimeSeries ?? []) {
        const metric = String(series?.dailyMetric ?? "");
        for (const v of series?.timeSeries?.datedValues ?? []) {
          const n = Number(v?.value ?? 0) || 0;
          if (metric === "CALL_CLICKS") t.calls += n;
          else if (metric === "WEBSITE_CLICKS") t.website += n;
          else if (metric === "BUSINESS_DIRECTION_REQUESTS") t.directions += n;
          else t.views += n;
        }
      }
    return t;
  } catch (e) {
    console.error("account-manager performance", businessId, String(e));
    return null;
  }
}
async function runBusiness(admin, b, force) {
  const am = b.account_manager ?? {};
  if (am.paused === true && !force) return [];
  const sent = { ...am.sent ?? {} };
  const now = Date.now();
  const due = (key, every) => force || !sent[key] || now - new Date(sent[key]).getTime() >= every - 36e5;
  const name = String(b.name ?? "Your business");
  const app = APP();
  const done = [];
  const since = (ms) => new Date(now - ms).toISOString();
  const count = async (q) => (await q).count ?? 0;
  const u = am.updates;
  if (u?.on && due("updates", Math.max(1, Number(u.everyDays) || 10) * DAY)) {
    const to = pick(u.ask, am.me, u.askEmails ?? []);
    const copy = pick(u.copy, am.me, u.copyEmails ?? []);
    if (to.length) {
      await mail(
        to,
        name,
        "Anything new to post about?",
        `Anything new at ${name} to post about?`,
        [
          "New courses, results, events, offers, staff, or anything customers should know \u2014 just reply to this email with a few lines and we will turn it into Google posts.",
          "Photos help too: use the button to upload them from your phone."
        ],
        b.public_key ? { label: "Upload photos", url: `${app}/upload/${b.public_key}` } : void 0,
        copy.join(", ") || void 0
      );
      sent.updates = (/* @__PURE__ */ new Date()).toISOString();
      done.push("updates");
    }
  }
  const A = am.alerts ?? {};
  const on = (k) => !!A[k]?.on && alertTo(am, A[k]).length > 0;
  if (on("lowReviews") && due("lowReviews", WEEK)) {
    const n = await count(admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", b.id).gte("review_created_at", since(30 * DAY)));
    if (n < 4 || force) {
      await mail(alertTo(am, A.lowReviews), name, "You\u2019re not getting enough reviews", "You\u2019re not getting enough reviews", [`${name} got ${n} new Google review${n === 1 ? "" : "s"} in the last 30 days. Businesses that rank well get several every week.`, "Add more customers so review requests go out to them."], { label: "Add customers", url: `${app}/contacts?tab=add` });
      sent.lowReviews = (/* @__PURE__ */ new Date()).toISOString();
      done.push("lowReviews");
    }
  }
  if (on("greatReviews") && due("greatReviews", WEEK)) {
    const n = await count(admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("rating", 5).gte("review_created_at", since(WEEK)));
    if (n >= 3 || force) {
      await mail(alertTo(am, A.greatReviews), name, "Doing great with reviews", "You\u2019re doing great with reviews!", [`${n} new five-star Google review${n === 1 ? "" : "s"} this week. Keep adding customers to keep it going.`], { label: "See reviews", url: `${app}/reviews` });
      sent.greatReviews = (/* @__PURE__ */ new Date()).toISOString();
      done.push("greatReviews");
    }
  }
  const photos7 = on("greatImages") || on("weeklySummary") ? await count(admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", b.id).neq("source", "gbp").gte("created_at", since(WEEK))) : 0;
  if (on("greatImages") && due("greatImages", WEEK) && (photos7 >= 5 || force)) {
    await mail(alertTo(am, A.greatImages), name, "Doing great with image uploading", "You\u2019re doing great with photos!", [`${photos7} photo${photos7 === 1 ? "" : "s"} uploaded this week. Fresh photos keep the Google profile active and feed new posts and videos.`]);
    sent.greatImages = (/* @__PURE__ */ new Date()).toISOString();
    done.push("greatImages");
  }
  if (on("needImages") && due("needImages", WEEK)) {
    const n = await count(admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", b.id).neq("source", "gbp").gte("created_at", since(30 * DAY)));
    if (n === 0 || force) {
      await mail(alertTo(am, A.needImages), name, "Need to upload more images", "Time for new photos", ["No new photos were uploaded in the last 30 days. New photos keep the Google profile fresh and give us material for posts and videos."], b.public_key ? { label: "Upload photos", url: `${app}/upload/${b.public_key}` } : void 0);
      sent.needImages = (/* @__PURE__ */ new Date()).toISOString();
      done.push("needImages");
    }
  }
  let snapshot = am.snapshot;
  if (on("profileChange") && due("profileCheck", DAY)) {
    const cur = await profileSnapshot(admin, b.id);
    if (cur) {
      const changed = snapshot ? Object.keys(cur).filter((k) => (snapshot[k] ?? "") !== cur[k]) : [];
      if (changed.length || force && snapshot) {
        await mail(
          alertTo(am, A.profileChange),
          name,
          "A change was made to your profile",
          "A change was made to your Google profile",
          changed.length ? changed.map((k) => `${k}: "${(snapshot[k] || "\u2014").slice(0, 200)}" \u2192 "${(cur[k] || "\u2014").slice(0, 200)}"`) : ["Test email: no changes since the last check."],
          { label: "Open Profile optimization", url: `${app}/business/optimize` }
        );
        done.push("profileChange");
      }
      snapshot = cur;
      sent.profileCheck = (/* @__PURE__ */ new Date()).toISOString();
    }
  }
  if (on("weeklySummary") && due("weeklySummary", WEEK)) {
    const w = since(WEEK);
    const [posts, replies, videos, reviews] = await Promise.all([
      count(admin.from("business_posts").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("status", "published").gte("published_at", w)),
      count(admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("reply_source", "app").gte("reply_at", w)),
      count(admin.from("business_videos").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("status", "posted").gte("updated_at", w)),
      count(admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", b.id).gte("review_created_at", w))
    ]);
    await mail(alertTo(am, A.weeklySummary), name, "Weekly summary of automations", "Your week with Local Octo", [`Google posts published: ${posts}`, `Review replies sent: ${replies}`, `Videos posted: ${videos}`, `Photos uploaded: ${photos7}`, `New Google reviews: ${reviews}`], { label: "See the calendar", url: `${app}/automation/calendar` });
    sent.weeklySummary = (/* @__PURE__ */ new Date()).toISOString();
    done.push("weeklySummary");
  }
  const rc = am.report;
  const rTo = uniq(rc?.to === "people" ? rc.emails ?? [] : [am.me ?? ""]);
  if (rc?.on && rTo.length && due("report", 30 * DAY)) {
    const sec = { performance: true, reviews: true, work: true, ranking: true, ...rc.sections ?? {} };
    const m = since(30 * DAY);
    const lines = [];
    if (rc.intro?.trim()) lines.push(...rc.intro.trim().split(/\n+/).map((l) => l.trim()).filter(Boolean));
    if (sec.performance) {
      const p = await performance30(admin, b.id);
      if (p) lines.push(`On Google (last 30 days): ${p.views.toLocaleString("en-IN")} profile views \xB7 ${p.calls} calls \xB7 ${p.website} website clicks \xB7 ${p.directions} direction requests.`);
    }
    if (sec.reviews) {
      const { data: rv } = await admin.from("reviews").select("rating").eq("business_id", b.id).gte("review_created_at", m);
      const n = rv?.length ?? 0;
      const avg = n ? (rv.reduce((a, r) => a + Number(r.rating), 0) / n).toFixed(1) : null;
      lines.push(`Reviews: ${n} new Google review${n === 1 ? "" : "s"}${avg ? `, average ${avg}\u2605` : ""}.`);
    }
    if (sec.work) {
      const [posts, photos, videos, faqs, replies] = await Promise.all([
        count(admin.from("business_posts").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("status", "published").gte("published_at", m)),
        count(admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", b.id).neq("source", "gbp").gte("gbp_uploaded_at", m)),
        count(admin.from("business_videos").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("status", "posted").gte("updated_at", m)),
        count(admin.from("faqs").select("id", { count: "exact", head: true }).eq("business_id", b.id).gte("created_at", m)),
        count(admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("reply_source", "app").gte("reply_at", m))
      ]);
      lines.push(`Work done: ${posts} Google posts \xB7 ${photos} photos uploaded \xB7 ${videos} videos \xB7 ${faqs} FAQs \xB7 ${replies} review replies.`);
    }
    if (sec.ranking) {
      const { data: au } = await admin.from("business_audits").select("report, created_at").eq("business_id", b.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
      const r = Number(au?.report?.searchRank);
      if (Number.isFinite(r) && r > 0) lines.push(`Google Maps ranking: #${r > 20 ? "20+" : r} on average for your main keywords (latest audit, ${new Date(au.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}).`);
    }
    await mail(rTo, name, rc.subject?.trim() || "Your monthly report", rc.subject?.trim() || `Your month with Local Octo`, lines.length ? lines : ["Your monthly report is ready."], { label: "Open the full report", url: `${app}/reports` });
    sent.report = (/* @__PURE__ */ new Date()).toISOString();
    done.push("report");
  }
  await admin.from("businesses").update({ account_manager: { ...am, sent, ...snapshot ? { snapshot } : {} } }).eq("id", b.id);
  return done;
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin = adminClient();
  const secret = Deno.env.get("CRON_SECRET") ?? "";
  const given = req.headers.get("x-cron-secret") ?? new URL(req.url).searchParams.get("secret") ?? "";
  if (!secret || !safeEqual(given, secret)) {
    const user = await getUser(req, admin);
    if (!user) return json({ error: "Unauthorized" }, 401);
    const { businessId } = await req.json().catch(() => ({}));
    if (!businessId || !await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
    const { data: b } = await admin.from("businesses").select("id, name, public_key, account_manager").eq("id", businessId).single();
    try {
      return json({ sent: await runBusiness(admin, b, true) });
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : "Could not send" }, 500);
    }
  }
  const { data: rows } = await admin.from("businesses").select("id, name, public_key, account_manager").neq("account_manager", "{}");
  const results = {};
  for (const b of rows ?? []) {
    try {
      results[b.id] = await runBusiness(admin, b, false);
    } catch (e) {
      console.error("account-manager", b.id, String(e));
      results[b.id] = e instanceof Error ? e.message : "failed";
    }
  }
  return json({ ok: true, businesses: (rows ?? []).length, results });
});
