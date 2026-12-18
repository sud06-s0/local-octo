// supabase/dashboard/client-login/index.ts
// @ts-nocheck
// supabase/functions/_shared/supabase.ts
import { createClient } from "npm:@supabase/supabase-js@2";
function secretKey() {
  const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (raw) {
    try {
      const keys = JSON.parse(raw);
      const key2 = keys.default ?? Object.values(keys)[0];
      if (key2) return key2;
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

// supabase/functions/_shared/storage.ts
import { AwsClient } from "npm:aws4fetch@1.0.20";
var BUCKET = "business-assets";
var R2_PREFIX = "r2:";
var env = (k) => Deno.env.get(k)?.trim() ?? "";
var client = null;
function r2() {
  client ??= new AwsClient({ accessKeyId: env("R2_ACCESS_KEY_ID"), secretAccessKey: env("R2_SECRET_ACCESS_KEY"), service: "s3", region: "auto" });
  return client;
}
var encodeKey = (key2) => key2.split("/").map(encodeURIComponent).join("/");
var objectUrl = (key2) => `https://${env("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com/${env("R2_BUCKET")}/${encodeKey(key2)}`;
var isR2 = (path) => !!path?.startsWith(R2_PREFIX);
var keyOf = (path) => isR2(path) ? path.slice(R2_PREFIX.length) : path;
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

// supabase/functions/client-login/index.ts
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  if (!await isAgency(admin, user.id)) return json({ error: "Only agency accounts can create client logins" }, 403);
  const body = await req.json().catch(() => ({}));
  if (body.action === "delete-business") {
    const id = String(body.businessId ?? "");
    if (!id || !await isMember(admin, user.id, id)) return json({ error: "Not allowed" }, 403);
    const { data: b } = await admin.from("businesses").select("name").eq("id", id).maybeSingle();
    if (!b) return json({ error: "Business not found" }, 404);
    if (String(body.name ?? "").trim().toLowerCase() !== String(b.name).trim().toLowerCase()) return json({ error: "The name does not match" }, 400);
    const [{ data: photos }, { data: videos }, { data: posts }] = await Promise.all([
      admin.from("business_photos").select("path, seo_path").eq("business_id", id),
      admin.from("business_videos").select("video_path").eq("business_id", id),
      admin.from("business_posts").select("image_path").eq("business_id", id)
    ]);
    const files = [...(photos ?? []).flatMap((p) => [p.path, p.seo_path]), ...(videos ?? []).map((v) => v.video_path), ...(posts ?? []).map((p) => p.image_path)].filter(Boolean);
    for (let i = 0; i < files.length; i += 100) {
      try {
        await removeFiles(admin, files.slice(i, i + 100));
      } catch (e) {
        console.error("delete-business files", String(e));
      }
    }
    const { data: members } = await admin.from("business_members").select("user_id").eq("business_id", id);
    const memberIds = (members ?? []).map((m) => m.user_id).filter((u) => u !== user.id);
    const { data: clients } = memberIds.length ? await admin.from("profiles").select("id").in("id", memberIds).eq("account_type", "client").eq("is_platform_admin", false) : { data: [] };
    const orphans = [];
    for (const c of clients ?? []) {
      const { count } = await admin.from("business_members").select("business_id", { count: "exact", head: true }).eq("user_id", c.id).neq("business_id", id);
      if (!count) orphans.push(c.id);
    }
    const { error } = await admin.from("businesses").delete().eq("id", id);
    if (error) return json({ error: error.message }, 500);
    for (const u of orphans) {
      const { error: e } = await admin.auth.admin.deleteUser(u);
      if (e) console.error("delete-business login", u, e.message);
    }
    return json({ ok: true, removedLogins: orphans.length });
  }
  if (body.action === "users" || body.action === "save-user" || body.action === "remove-user" || body.action === "reset-mfa") {
    const [{ data: own }, { data: me }] = await Promise.all([
      admin.from("business_members").select("business_id").eq("user_id", user.id),
      admin.from("profiles").select("is_platform_admin").eq("id", user.id).maybeSingle()
    ]);
    const { data: everyBiz } = me?.is_platform_admin ? await admin.from("businesses").select("id") : { data: null };
    const myBiz = [.../* @__PURE__ */ new Set([...(own ?? []).map((m) => m.business_id), ...(everyBiz ?? []).map((b) => b.id)])];
    if (body.action === "users") {
      const { data: members } = myBiz.length ? await admin.from("business_members").select("business_id, user_id").in("business_id", myBiz) : { data: [] };
      const ids = [...new Set((members ?? []).map((m) => m.user_id))].filter((id) => id !== user.id);
      const { data: profiles } = ids.length ? await admin.from("profiles").select("id, email, full_name").in("id", ids).eq("account_type", "client").eq("is_platform_admin", false) : { data: [] };
      const clientIds = (profiles ?? []).map((p) => p.id);
      const [{ data: perms }, { data: creds }] = clientIds.length ? await Promise.all([
        admin.from("user_permissions").select("user_id, permissions, all_businesses").in("user_id", clientIds),
        admin.from("client_credentials").select("user_id, password_enc").in("user_id", clientIds)
      ]) : [{ data: [] }, { data: [] }];
      const users = await Promise.all(
        (profiles ?? []).map(async (p) => {
          const enc = (creds ?? []).find((c) => c.user_id === p.id)?.password_enc;
          return {
            id: p.id,
            email: p.email,
            full_name: p.full_name ?? "",
            businessIds: (members ?? []).filter((m) => m.user_id === p.id).map((m) => m.business_id),
            permissions: (perms ?? []).find((x) => x.user_id === p.id)?.permissions ?? null,
            allBusinesses: !!(perms ?? []).find((x) => x.user_id === p.id)?.all_businesses,
            // 2-step (Google Authenticator) set up
            twoStep: await admin.auth.admin.mfa.listFactors({ userId: p.id }).then(({ data }) => (data?.factors ?? []).some((f) => f.status === "verified")).catch(() => false),
            password: enc ? await decrypt(enc).catch(() => null) : null
          };
        })
      );
      users.sort((a, b) => String(a.full_name || a.email).localeCompare(String(b.full_name || b.email)));
      return json({ users });
    }
    if (body.action === "remove-user") {
      const target2 = String(body.userId ?? "");
      if (!target2 || target2 === user.id) return json({ error: "Pick a user" }, 400);
      const { data: prof } = await admin.from("profiles").select("account_type, is_platform_admin").eq("id", target2).maybeSingle();
      if (!prof || prof.account_type !== "client" || prof.is_platform_admin) return json({ error: "Only client logins can be removed here" }, 403);
      if (myBiz.length) await admin.from("business_members").delete().eq("user_id", target2).in("business_id", myBiz);
      return json({ ok: true });
    }
    if (body.action === "reset-mfa") {
      const target2 = String(body.userId ?? "");
      if (!target2) return json({ error: "Pick a user" }, 400);
      const { data: prof } = await admin.from("profiles").select("account_type, is_platform_admin").eq("id", target2).maybeSingle();
      if (!prof || prof.account_type !== "client" || prof.is_platform_admin) return json({ error: "Only client logins can be reset here" }, 403);
      const { count } = myBiz.length ? await admin.from("business_members").select("business_id", { count: "exact", head: true }).eq("user_id", target2).in("business_id", myBiz) : { count: 0 };
      if (!count) return json({ error: "Not allowed" }, 403);
      const { data, error } = await admin.auth.admin.mfa.listFactors({ userId: target2 });
      if (error) return json({ error: error.message }, 500);
      let removed = 0;
      for (const f of data?.factors ?? []) {
        const { error: e } = await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId: target2 });
        if (e) return json({ error: e.message }, 500);
        removed++;
      }
      return json({ ok: true, removed });
    }
    const SCREENS = ["dashboard", "business", "contacts", "messaging", "automation", "reviews", "reports", "competition", "audit", "integrations", "photos"];
    const permissions = {};
    for (const k of SCREENS) {
      const v = String(body.permissions?.[k] ?? "hide");
      permissions[k] = ["edit", "view", "hide"].includes(v) ? v : "hide";
    }
    const all = body.allBusinesses === true;
    const { data: everyOne } = all ? await admin.from("businesses").select("id") : { data: null };
    const wanted = all ? (everyOne ?? []).map((b) => b.id) : [...new Set((body.businessIds ?? []).map(String))].filter((id) => myBiz.includes(id));
    if (!wanted.length) return json({ error: "Pick at least one business" }, 400);
    const fullName = `${String(body.firstName ?? "").trim()} ${String(body.lastName ?? "").trim()}`.trim().slice(0, 120);
    let target = String(body.userId ?? "");
    let newPassword;
    if (target) {
      const { data: prof } = await admin.from("profiles").select("account_type, is_platform_admin").eq("id", target).maybeSingle();
      if (!prof || prof.account_type !== "client" || prof.is_platform_admin) return json({ error: "Only client logins can be edited here" }, 403);
      await admin.from("profiles").update({ full_name: fullName }).eq("id", target);
      await admin.auth.admin.updateUserById(target, { user_metadata: { full_name: fullName } });
    } else {
      const email2 = String(body.email ?? "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email2)) return json({ error: "Enter a valid email" }, 400);
      const { data: existing2 } = await admin.from("profiles").select("id, account_type, is_platform_admin").ilike("email", email2).maybeSingle();
      if (existing2 && (existing2.account_type !== "client" || existing2.is_platform_admin)) return json({ error: "This email is an agency account. Use a client email." }, 400);
      if (existing2) target = existing2.id;
      else {
        newPassword = String(body.password ?? "") || makePassword();
        if (newPassword.length < 8) return json({ error: "Password must be at least 8 characters" }, 400);
        const { data, error } = await admin.auth.admin.createUser({ email: email2, password: newPassword, email_confirm: true, user_metadata: { full_name: fullName } });
        if (error || !data.user) return json({ error: error?.message ?? "Could not create the login" }, 400);
        target = data.user.id;
        await savePassword(admin, target, newPassword, user.id);
        await admin.from("profiles").upsert({ id: target, email: email2, full_name: fullName, account_type: "client" }, { onConflict: "id" });
      }
    }
    const { data: current } = all ? await admin.from("business_members").select("business_id").eq("user_id", target) : await admin.from("business_members").select("business_id").eq("user_id", target).in("business_id", myBiz);
    const have = (current ?? []).map((m) => m.business_id);
    const add = wanted.filter((id) => !have.includes(id));
    const drop = have.filter((id) => !wanted.includes(id));
    if (add.length) await admin.from("business_members").upsert(add.map((business_id) => ({ business_id, user_id: target, role: "member" })), { onConflict: "business_id,user_id", ignoreDuplicates: true });
    if (drop.length) await admin.from("business_members").delete().eq("user_id", target).in("business_id", drop);
    const { error: permError } = await admin.from("user_permissions").upsert({ user_id: target, permissions, all_businesses: all, updated_by: user.id, updated_at: (/* @__PURE__ */ new Date()).toISOString() });
    if (permError)
      return json({ error: permError.message.includes("all_businesses") ? "Run 20261216000002_all_businesses.sql in Supabase first" : permError.message.includes("user_permissions") ? "Run the SQL for user permissions first" : permError.message }, 500);
    return json({ ok: true, id: target, password: newPassword });
  }
  if (body.action === "passwords" || body.action === "reset") {
    const bid = String(body.businessId ?? "");
    if (!bid || !await isMember(admin, user.id, bid)) return json({ error: "Pick one of your businesses" }, 403);
    const { data: members } = await admin.from("business_members").select("user_id").eq("business_id", bid);
    const ids = (members ?? []).map((m) => m.user_id);
    const { data: clients } = ids.length ? await admin.from("profiles").select("id").in("id", ids).eq("account_type", "client").eq("is_platform_admin", false) : { data: [] };
    const clientIds = new Set((clients ?? []).map((c) => c.id));
    if (body.action === "passwords") {
      const { data: rows } = clientIds.size ? await admin.from("client_credentials").select("user_id, password_enc").in("user_id", [...clientIds]) : { data: [] };
      const byId = new Map((rows ?? []).map((r) => [r.user_id, r.password_enc]));
      const passwords = {};
      for (const id of clientIds) {
        const enc = byId.get(id);
        passwords[id] = enc ? await decrypt(enc).catch(() => null) : null;
      }
      return json({ passwords });
    }
    const target = String(body.userId ?? "");
    if (!clientIds.has(target)) return json({ error: "This login is not a client of this business" }, 403);
    const fresh = makePassword();
    const { error } = await admin.auth.admin.updateUserById(target, { password: fresh });
    if (error) return json({ error: error.message }, 400);
    const saveErr = await savePassword(admin, target, fresh, user.id);
    if (saveErr) return json({ ok: true, password: fresh, warning: `Password changed, but not saved for later: ${saveErr}` });
    return json({ ok: true, password: fresh });
  }
  let businessId = String(body.businessId ?? "");
  const newBusinessName = String(body.newBusinessName ?? "").trim().slice(0, 120);
  const name = String(body.name ?? "").trim().slice(0, 120);
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  if (!newBusinessName && (!businessId || !await isMember(admin, user.id, businessId))) return json({ error: "Pick one of your businesses" }, 403);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Enter a valid email" }, 400);
  const { data: existing } = await admin.from("profiles").select("id, account_type, is_platform_admin").ilike("email", email).maybeSingle();
  if (existing && (existing.account_type !== "client" || existing.is_platform_admin)) {
    return json({ error: "This email is an agency account. Client logins must use a client email." }, 400);
  }
  let userId = existing?.id;
  let created = false;
  if (!userId) {
    if (password.length < 8) return json({ error: "Password must be at least 8 characters" }, 400);
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      // can sign in straight away, no confirmation email
      user_metadata: { full_name: name }
    });
    if (error || !data.user) return json({ error: error?.message ?? "Could not create the login" }, 400);
    userId = data.user.id;
    created = true;
    await savePassword(admin, userId, password, user.id);
    await admin.from("profiles").upsert({ id: userId, email, full_name: name, account_type: "client" }, { onConflict: "id" });
  }
  if (newBusinessName) {
    const { data: biz, error: bizError } = await admin.from("businesses").insert({ name: newBusinessName, created_by: user.id }).select("id, messaging").single();
    if (bizError || !biz) return json({ error: `Login ${created ? "created" : "found"}, but the business could not be created` }, 500);
    businessId = biz.id;
    await admin.from("businesses").update({ messaging: { ...biz.messaging ?? {}, businessName: newBusinessName } }).eq("id", businessId);
    await admin.from("business_members").insert({ business_id: businessId, user_id: user.id, role: "owner" });
  }
  const { error: memberError } = await admin.from("business_members").upsert({ business_id: businessId, user_id: userId, role: "member" }, { onConflict: "business_id,user_id", ignoreDuplicates: true });
  if (memberError) return json({ error: "Login created, but could not give access to the business" }, 500);
  return json({ ok: true, created, businessId });
});
function makePassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => chars[b % chars.length]).join("");
}
var keyPromise = null;
function key() {
  keyPromise ??= (async () => {
    const secret = Deno.env.get("CLIENT_PASSWORD_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`client-login:${secret}`));
    return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  })();
  return keyPromise;
}
var b64 = (u) => btoa(String.fromCharCode(...u));
var unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function encrypt(text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(), new TextEncoder().encode(text)));
  return `${b64(iv)}.${b64(ct)}`;
}
async function decrypt(enc) {
  const [iv, ct] = enc.split(".");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await key(), unb64(ct));
  return new TextDecoder().decode(pt);
}
async function savePassword(admin, userId, password, by) {
  const { error } = await admin.from("client_credentials").upsert({ user_id: userId, password_enc: await encrypt(password), updated_by: by, updated_at: (/* @__PURE__ */ new Date()).toISOString() }, { onConflict: "user_id" });
  return error ? error.message : null;
}
