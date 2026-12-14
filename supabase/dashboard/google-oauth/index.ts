// supabase/dashboard/google-oauth/index.ts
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
function functionsUrl() {
  return `${Deno.env.get("SUPABASE_URL")}/functions/v1`;
}

// supabase/functions/_shared/gbp.ts
var COLORS = ["#9a4dff", "#7b2ff2", "#b06cff", "#5a1fb0", "#8233ea", "#3d1a7a", "#a866ff", "#6b3fa0"];
var STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
var redirectUri = () => Deno.env.get("GOOGLE_REDIRECT_URI")?.trim() || `${functionsUrl()}/google-oauth`;
function oauthConfig() {
  const clientId = Deno.env.get("GOOGLE_OAUTH_CLIENT_ID") ?? "";
  const clientSecret = Deno.env.get("GOOGLE_OAUTH_CLIENT_SECRET") ?? "";
  if (!clientId || !clientSecret) throw new Error("GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET are not set in Supabase secrets");
  return { clientId, clientSecret };
}
var b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
var fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function hmac(value) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secretKey()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value))));
}
async function verifyState(raw) {
  const [body, sig] = raw.split(".");
  if (!body || !sig || await hmac(body) !== sig) return null;
  try {
    const s = JSON.parse(new TextDecoder().decode(fromB64url(body)));
    return s.e > Date.now() ? s : null;
  } catch {
    return null;
  }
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
async function exchangeCode(code) {
  const { clientId, clientSecret } = oauthConfig();
  const t = await tokenRequest({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri(), grant_type: "authorization_code" });
  let email = "";
  if (t.id_token) {
    try {
      email = JSON.parse(new TextDecoder().decode(fromB64url(t.id_token.split(".")[1]))).email ?? "";
    } catch {
    }
  }
  return { accessToken: t.access_token, refreshToken: t.refresh_token ?? "", email };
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
async function listLocations(token) {
  const out = [];
  let accPage = "";
  do {
    const acc = await gbp(token, `https://mybusinessaccountmanagement.googleapis.com/v1/accounts?pageSize=20${accPage ? `&pageToken=${accPage}` : ""}`);
    for (const a of acc.accounts ?? []) {
      let locPage = "";
      do {
        const q = new URLSearchParams({ readMask: "name,title,storefrontAddress,metadata", pageSize: "100" });
        if (locPage) q.set("pageToken", locPage);
        const loc = await gbp(token, `https://mybusinessbusinessinformation.googleapis.com/v1/${a.name}/locations?${q}`);
        for (const l of loc.locations ?? []) {
          const addr = l.storefrontAddress;
          out.push({
            accountName: a.name,
            locationName: l.name,
            title: l.title ?? "",
            address: addr ? [...addr.addressLines ?? [], addr.locality, addr.administrativeArea].filter(Boolean).join(", ") : "",
            placeId: l.metadata?.placeId ?? null,
            reviewUrl: l.metadata?.newReviewUri ?? null,
            mapsUrl: l.metadata?.mapsUri ?? null
          });
        }
        locPage = loc.nextPageToken ?? "";
      } while (locPage);
    }
    accPage = acc.nextPageToken ?? "";
  } while (accPage);
  return out;
}
async function linkLocation(admin, businessId, l) {
  await admin.from("google_connections").update({ account_name: l.accountName, location_name: l.locationName, location_title: l.title }).eq("business_id", businessId);
  const { data: b } = await admin.from("businesses").select("name").eq("id", businessId).single();
  const patch = {};
  if (l.placeId) patch.place_id = l.placeId;
  if (l.reviewUrl || l.placeId) patch.review_link = l.reviewUrl ?? `https://search.google.com/local/writereview?placeid=${l.placeId}`;
  if (l.mapsUrl) patch.maps_url = l.mapsUrl;
  else if (l.placeId) patch.maps_url = `https://www.google.com/maps/place/?q=place_id:${l.placeId}`;
  if (l.address) patch.address = l.address;
  if (!b?.name?.trim() && l.title) patch.name = l.title;
  if (Object.keys(patch).length) await admin.from("businesses").update(patch).eq("id", businessId);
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

// supabase/functions/_shared/invites.ts
var PICK_WINDOW_MS = 60 * 6e4;
async function loadInvite(admin, id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data } = await admin.from("gbp_invites").select("*").eq("id", id).maybeSingle();
  return data ?? null;
}
var inviteOpen = (inv) => !inv.used_at && new Date(inv.expires_at).getTime() > Date.now();
async function finishInvite(admin, inv, picked) {
  const ids = [];
  const names = [];
  const { data: mine } = await admin.from("business_members").select("business_id").eq("user_id", inv.created_by);
  const mineIds = (mine ?? []).map((m) => m.business_id);
  const { data: existing } = mineIds.length ? await admin.from("google_connections").select("business_id, location_name").in("business_id", mineIds) : { data: [] };
  for (const l of picked) {
    let businessId = (existing ?? []).find((c) => c.location_name === l.locationName)?.business_id;
    if (!businessId) {
      const { data: b, error } = await admin.from("businesses").insert({ name: l.title || "New business", address: l.address || "", created_by: inv.created_by }).select("id, messaging").single();
      if (error || !b) throw new Error(error?.message ?? "Could not add the business");
      businessId = b.id;
      await admin.from("businesses").update({ messaging: { ...b.messaging ?? {}, businessName: l.title } }).eq("id", businessId);
      await admin.from("business_members").insert({ business_id: businessId, user_id: inv.created_by, role: "owner" });
    }
    await admin.from("google_connections").upsert({
      business_id: businessId,
      google_email: inv.google_email,
      refresh_token: inv.refresh_token,
      account_name: null,
      location_name: null,
      location_title: "",
      connected_by: inv.created_by,
      connected_at: (/* @__PURE__ */ new Date()).toISOString(),
      last_sync_at: null
    });
    await linkLocation(admin, businessId, l);
    ids.push(businessId);
    names.push(l.title);
  }
  await admin.from("gbp_invites").update({ used_at: (/* @__PURE__ */ new Date()).toISOString(), business_ids: ids, refresh_token: null }).eq("id", inv.id);
  const work = Promise.all(ids.map((id) => syncReviews(admin, id).catch((e) => console.error("invite sync", id, String(e)))));
  const rt = globalThis.EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(work);
  return { ids, names };
}

// supabase/functions/google-oauth/index.ts
function back(returnUrl, status, message = "") {
  let url;
  try {
    url = new URL(returnUrl);
  } catch {
    return new Response(message || status, { status: 400 });
  }
  url.searchParams.set("google", status);
  if (message) url.searchParams.set("google_message", message.slice(0, 200));
  return new Response(null, { status: 302, headers: { Location: url.toString() } });
}
Deno.serve(async (req) => {
  const q = new URL(req.url).searchParams;
  const state = await verifyState(q.get("state") ?? "");
  if (!state) return new Response("This Google sign-in link has expired. Go back to the app and click Connect again.", { status: 400 });
  if (q.get("error")) return back(state.r, "error", q.get("error") === "access_denied" ? "Google access was not allowed" : q.get("error"));
  const code = q.get("code");
  if (!code) return back(state.r, "error", "Google did not return a code");
  const admin = adminClient();
  try {
    const { accessToken, refreshToken, email } = await exchangeCode(code);
    if (!refreshToken) return back(state.r, "error", "Google did not return offline access. Try Connect again.");
    if (state.i) {
      const inv = await loadInvite(admin, state.i);
      if (!inv || !inviteOpen(inv)) return back(state.r, "error", "This invite link has expired or was already used");
      await admin.from("gbp_invites").update({ refresh_token: refreshToken, google_email: email, google_connected_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", inv.id);
      const locations2 = await listLocations(accessToken).catch(() => []);
      if (!locations2.length) return back(state.r, "error", "No Google Business Profile found on this Google account. Sign in with the account that manages the business.");
      if (locations2.length === 1) {
        await finishInvite(admin, { ...inv, refresh_token: refreshToken, google_email: email }, locations2);
        return back(state.r, "connected");
      }
      return back(state.r, "choose");
    }
    await admin.from("google_connections").upsert({
      business_id: state.b,
      google_email: email,
      refresh_token: refreshToken,
      account_name: null,
      location_name: null,
      location_title: "",
      connected_by: state.u,
      connected_at: (/* @__PURE__ */ new Date()).toISOString(),
      last_sync_at: null
    });
    const locations = await listLocations(accessToken).catch(() => []);
    if (locations.length === 1) {
      await linkLocation(admin, state.b, locations[0]);
      return back(state.r, "connected");
    }
    return back(state.r, locations.length ? "choose" : "error", locations.length ? "" : "No Google Business Profile found on this Google account");
  } catch (e) {
    return back(state.r, "error", e instanceof Error ? e.message : "Google sign-in failed");
  }
});
