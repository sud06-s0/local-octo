// supabase/dashboard/social-oauth/index.ts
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

// supabase/functions/_shared/social.ts
var GRAPH_VERSION = "v25.0";
var GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
var LI_VERSION = "202609";
var socialRedirectUri = () => Deno.env.get("SOCIAL_REDIRECT_URI")?.trim() || `${functionsUrl()}/social-oauth`;
function cfg(p) {
  const id = Deno.env.get(p === "meta" ? "META_APP_ID" : "LINKEDIN_CLIENT_ID") ?? "";
  const secret = Deno.env.get(p === "meta" ? "META_APP_SECRET" : "LINKEDIN_CLIENT_SECRET") ?? "";
  if (!id || !secret) throw new Error(p === "meta" ? "META_APP_ID / META_APP_SECRET are not set in Supabase secrets" : "LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET are not set in Supabase secrets");
  return { id, secret };
}
var liScopes = () => Deno.env.get("LINKEDIN_SCOPES")?.trim() || "openid profile w_member_social";
async function graph(path, init = {}) {
  const res = await fetch(path.startsWith("http") ? path : `${GRAPH}${path}`, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.error) throw new Error(`Facebook: ${body?.error?.error_user_msg || body?.error?.message || `error ${res.status}`}`);
  return body;
}
function liHeaders(token, json = true) {
  return {
    Authorization: `Bearer ${token}`,
    "LinkedIn-Version": LI_VERSION,
    "X-Restli-Protocol-Version": "2.0.0",
    ...json ? { "Content-Type": "application/json" } : {}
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
async function exchangeSocialCode(p, code) {
  const { id, secret } = cfg(p);
  if (p === "meta") {
    const short = await graph(`/oauth/access_token?${new URLSearchParams({ client_id: id, client_secret: secret, redirect_uri: socialRedirectUri(), code })}`);
    const long = await graph(`/oauth/access_token?${new URLSearchParams({ grant_type: "fb_exchange_token", client_id: id, client_secret: secret, fb_exchange_token: short.access_token })}`);
    const token2 = String(long.access_token);
    const me = await graph(`/me?fields=name&access_token=${encodeURIComponent(token2)}`).catch(() => ({}));
    const pages = await graph(`/me/accounts?fields=id,name,access_token,picture{url},instagram_business_account{id,username}&limit=100&access_token=${encodeURIComponent(token2)}`);
    const choices = (pages.data ?? []).map((pg) => ({
      id: String(pg.id),
      name: String(pg.name ?? ""),
      picture: pg.picture?.data?.url ?? "",
      token: String(pg.access_token ?? ""),
      igId: pg.instagram_business_account?.id ?? void 0,
      igUsername: pg.instagram_business_account?.username ?? void 0,
      kind: "page"
    }));
    return {
      accountName: String(me.name ?? ""),
      token: token2,
      expiresAt: long.expires_in ? new Date(Date.now() + Number(long.expires_in) * 1e3).toISOString() : null,
      refreshToken: null,
      refreshExpiresAt: null,
      choices
    };
  }
  const res = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: id, client_secret: secret, redirect_uri: socialRedirectUri() })
  });
  const t = await res.json().catch(() => ({}));
  if (!res.ok || !t.access_token) throw new Error(`LinkedIn: ${t.error_description || t.error || `sign-in failed (${res.status})`}`);
  const token = String(t.access_token);
  return {
    token,
    expiresAt: t.expires_in ? new Date(Date.now() + Number(t.expires_in) * 1e3).toISOString() : null,
    refreshToken: t.refresh_token ? String(t.refresh_token) : null,
    refreshExpiresAt: t.refresh_token_expires_in ? new Date(Date.now() + Number(t.refresh_token_expires_in) * 1e3).toISOString() : null,
    ...await linkedinChoices(token)
  };
}
async function linkedinChoices(token) {
  const choices = [];
  let accountName = "";
  try {
    const res = await fetch("https://api.linkedin.com/v2/userinfo", { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) {
      const me = await res.json();
      accountName = String(me.name ?? "");
      if (me.sub) choices.push({ id: `urn:li:person:${me.sub}`, name: accountName || "My profile", picture: me.picture ?? "", kind: "profile" });
    }
  } catch {
  }
  if (/r_organization_admin/.test(liScopes())) {
    try {
      const { body } = await li("/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=50", token);
      for (const el of (body.elements ?? []).slice(0, 20)) {
        const urn = String(el.organization ?? el.organizationTarget ?? "");
        const orgId = urn.split(":").pop();
        if (!orgId) continue;
        const org = await li(`/rest/organizations/${orgId}`, token).then((r) => r.body).catch(() => null);
        choices.push({ id: `urn:li:organization:${orgId}`, name: String(org?.localizedName ?? `Company page ${orgId}`), kind: "page" });
      }
    } catch (e) {
      console.error("linkedin orgs", String(e));
    }
  }
  return { accountName, choices };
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

// supabase/functions/social-oauth/index.ts
function back(returnUrl, platform, status, message = "") {
  let url;
  try {
    url = new URL(returnUrl);
  } catch {
    return new Response(message || status, { status: 400 });
  }
  url.searchParams.set("social", platform);
  url.searchParams.set("social_status", status);
  if (message) url.searchParams.set("social_message", message.slice(0, 200));
  return new Response(null, { status: 302, headers: { Location: url.toString() } });
}
Deno.serve(async (req) => {
  const q = new URL(req.url).searchParams;
  const state = await verifyState(q.get("state") ?? "");
  if (!state || state.p !== "meta" && state.p !== "linkedin") return new Response("This sign-in link has expired. Go back to the app and click Connect again.", { status: 400 });
  const p = state.p;
  const name = p === "meta" ? "Facebook" : "LinkedIn";
  if (q.get("error")) return back(state.r, p, "error", /denied|cancel/i.test(q.get("error") + (q.get("error_reason") ?? "")) ? `${name} access was not allowed` : q.get("error_description") || q.get("error"));
  const code = q.get("code");
  if (!code) return back(state.r, p, "error", `${name} did not return a code`);
  const admin = adminClient();
  try {
    const got = await exchangeSocialCode(p, code);
    if (!got.choices.length)
      return back(state.r, p, "error", p === "meta" ? "No Facebook Page found on this login. Sign in with an account that manages the business Page and tick the Page when Facebook asks." : "Nothing on this LinkedIn login can be posted to");
    const { error } = await admin.from("social_connections").upsert(
      {
        business_id: state.b,
        platform: p,
        account_name: got.accountName,
        user_token: got.token,
        user_token_expires_at: got.expiresAt,
        refresh_token: got.refreshToken,
        refresh_expires_at: got.refreshExpiresAt,
        choices: got.choices,
        page_id: null,
        page_name: "",
        page_token: null,
        ig_id: null,
        ig_username: "",
        picture: "",
        connected_by: state.u || null,
        connected_at: (/* @__PURE__ */ new Date()).toISOString()
      },
      { onConflict: "business_id,platform" }
    );
    if (error) throw new Error(error.message);
    if (got.choices.length === 1) {
      await chooseSocial(admin, state.b, p, got.choices[0].id);
      if (state.i) await admin.from("social_invites").update({ used_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", state.i);
      return back(state.r, p, "connected");
    }
    return back(state.r, p, "choose");
  } catch (e) {
    return back(state.r, p, "error", e instanceof Error ? e.message : `${name} sign-in failed`);
  }
});
