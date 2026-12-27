// supabase/dashboard/social/index.ts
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

// supabase/functions/_shared/gbp.ts
var b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function hmac(value) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secretKey()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value))));
}
async function signState(s) {
  const body = b64url(new TextEncoder().encode(JSON.stringify(s)));
  return `${body}.${await hmac(body)}`;
}

// supabase/functions/_shared/social.ts
var platformOf = (c) => c === "linkedin" ? "linkedin" : "meta";
var GRAPH_VERSION = "v25.0";
var GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
var LI_VERSION = "202609";
var META_SCOPES = "pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management";
var socialRedirectUri = () => Deno.env.get("SOCIAL_REDIRECT_URI")?.trim() || `${functionsUrl()}/social-oauth`;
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
var YT_SCOPES = "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly";
var liScopes = () => Deno.env.get("LINKEDIN_SCOPES")?.trim() || "r_basicprofile w_member_social w_organization_social rw_organization_admin";
function socialAuthUrl(p, state) {
  const { id } = cfg(p);
  if (p === "meta") {
    const q2 = new URLSearchParams({ client_id: id, redirect_uri: socialRedirectUri(), state, scope: META_SCOPES, response_type: "code" });
    return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${q2}`;
  }
  if (p === "youtube") {
    const q2 = new URLSearchParams({ client_id: id, redirect_uri: socialRedirectUri(), state, scope: YT_SCOPES, response_type: "code", access_type: "offline", prompt: "consent select_account" });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q2}`;
  }
  const q = new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: socialRedirectUri(), state, scope: liScopes() });
  return `https://www.linkedin.com/oauth/v2/authorization?${q}`;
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
    const r2 = await graph(`/${conn.page_id}/photos`, form({ url: image, message: withLink(text, link), access_token: token }));
    return `https://www.facebook.com/${r2.post_id || r2.id}`;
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
async function publishDueSocial(admin) {
  await admin.from("social_posts").update({ status: "scheduled" }).eq("status", "publishing").lt("updated_at", new Date(Date.now() - 15 * 6e4).toISOString());
  const { data: due } = await admin.from("social_posts").select("id").eq("status", "scheduled").lte("scheduled_for", (/* @__PURE__ */ new Date()).toISOString()).order("scheduled_for").limit(10);
  let ok = 0;
  for (const p of due ?? []) if ((await publishSocial(admin, p.id)).ok) ok++;
  return { due: (due ?? []).length, ok };
}

// supabase/functions/social/choose.ts
async function chooseSocial(admin, businessId, p, id) {
  const { data: conn } = await admin.from("social_connections").select("id, choices").eq("business_id", businessId).eq("platform", p).maybeSingle();
  if (!conn) throw new Error("Not connected");
  const c = (conn.choices ?? []).find((x) => x.id === id);
  if (!c) throw new Error("That page is not on this login");
  const { error } = await admin.from("social_connections").update({ page_id: c.id, page_name: c.name, page_token: c.token ?? null, ig_id: c.igId ?? null, ig_username: c.igUsername ?? "", picture: c.picture ?? "" }).eq("id", conn.id);
  if (error) throw new Error(error.message);
}

// supabase/functions/social/index.ts
var PLATFORMS = ["meta", "linkedin", "youtube"];
function view(c) {
  if (!c) return { connected: false };
  return {
    connected: true,
    accountName: c.account_name,
    needsChoice: !c.page_id,
    pageId: c.page_id,
    pageName: c.page_name,
    igUsername: c.ig_username || "",
    picture: c.picture || "",
    expiresAt: c.refresh_token ? null : c.user_token_expires_at,
    // only matters when it can't be refreshed
    connectedAt: c.connected_at
  };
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
    return json(await publishDueSocial(admin));
  }
  if (input.action?.startsWith("invite-")) {
    try {
      const { data: inv } = await admin.from("social_invites").select("id, business_id, platform, created_at, expires_at, used_at").eq("id", /^[0-9a-f-]{36}$/i.test(input.id ?? "") ? input.id : "00000000-0000-0000-0000-000000000000").maybeSingle();
      if (!inv) return json({ error: "This link is not valid" }, 404);
      const { data: biz } = await admin.from("businesses").select("name").eq("id", inv.business_id).maybeSingle();
      const { data: conn } = await admin.from("social_connections").select("page_id, page_name, ig_username, account_name, connected_at, choices").eq("business_id", inv.business_id).eq("platform", inv.platform).maybeSingle();
      const signedIn = !!conn && new Date(conn.connected_at).getTime() >= new Date(inv.created_at).getTime() - 1e3;
      const expired = !inv.used_at && new Date(inv.expires_at).getTime() < Date.now();
      const status = inv.used_at ? "done" : expired ? "expired" : signedIn && !conn.page_id ? "choose" : "open";
      if (input.action === "invite-info")
        return json({ business: biz?.name ?? "", platform: inv.platform, status, pageName: inv.used_at ? conn?.page_name ?? "" : "", igUsername: inv.used_at ? conn?.ig_username ?? "" : "" });
      if (status === "done") return json({ error: "This link was already used" }, 400);
      if (status === "expired") return json({ error: "This link has expired. Ask for a new one." }, 400);
      const p = inv.platform;
      if (input.action === "invite-start") {
        if (!input.returnUrl) return json({ error: "returnUrl is required" }, 400);
        const state = await signState({ b: inv.business_id, u: "", r: input.returnUrl, e: Date.now() + 15 * 6e4, p, i: inv.id });
        return json({ url: socialAuthUrl(p, state) });
      }
      if (input.action === "invite-choices") {
        if (!conn) return json({ error: "Sign in first" }, 400);
        return json({ choices: (conn.choices ?? []).map((x) => ({ id: x.id, name: x.name, picture: x.picture ?? "", igUsername: x.igUsername ?? "", kind: x.kind ?? "page" })) });
      }
      if (input.action === "invite-choose") {
        await chooseSocial(admin, inv.business_id, p, input.id2 ?? "");
        await admin.from("social_invites").update({ used_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", inv.id);
        return json({ ok: true });
      }
      return json({ error: "Unknown action" }, 400);
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  try {
    if (input.action === "publish") {
      const { data: p2 } = await admin.from("social_posts").select("business_id").eq("id", input.postId ?? "").maybeSingle();
      if (!p2) return json({ error: "Post not found" }, 404);
      if (!await isMember(admin, user.id, p2.business_id)) return json({ error: "Not allowed" }, 403);
      const r = await publishSocial(admin, input.postId);
      return r.error ? json({ error: r.error }, 400) : json(r);
    }
    const businessId = input.businessId ?? "";
    if (!businessId) return json({ error: "businessId is required" }, 400);
    if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
    if (input.action === "status") {
      const { data } = await admin.from("social_connections").select("*").eq("business_id", businessId);
      const by = new Map((data ?? []).map((c) => [c.platform, c]));
      return json({ meta: view(by.get("meta")), linkedin: view(by.get("linkedin")), youtube: view(by.get("youtube")) });
    }
    const p = input.platform;
    if (!PLATFORMS.includes(p)) return json({ error: "platform must be meta, linkedin or youtube" }, 400);
    if (input.action === "connect") {
      if (!input.returnUrl) return json({ error: "returnUrl is required" }, 400);
      const state = await signState({ b: businessId, u: user.id, r: input.returnUrl, e: Date.now() + 15 * 6e4, p });
      return json({ url: socialAuthUrl(p, state) });
    }
    if (input.action === "choices") {
      const { data: c } = await admin.from("social_connections").select("choices, page_id").eq("business_id", businessId).eq("platform", p).maybeSingle();
      if (!c) return json({ error: "Not connected" }, 400);
      return json({
        current: c.page_id,
        choices: (c.choices ?? []).map((x) => ({ id: x.id, name: x.name, picture: x.picture ?? "", igUsername: x.igUsername ?? "", kind: x.kind ?? "page" }))
      });
    }
    if (input.action === "choose") {
      await chooseSocial(admin, businessId, p, input.id ?? "");
      return json({ ok: true });
    }
    if (input.action === "invite") {
      const { data, error } = await admin.from("social_invites").insert({ business_id: businessId, platform: p, created_by: user.id }).select("id").single();
      if (error) throw new Error(error.message.includes("social_invites") ? "Run the SQL for social invite links first (20261215000008)" : error.message);
      return json({ id: data.id });
    }
    if (input.action === "disconnect") {
      await admin.from("social_connections").delete().eq("business_id", businessId).eq("platform", p);
      return json({ ok: true });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
