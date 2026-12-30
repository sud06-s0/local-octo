// supabase/dashboard/send-now/index.ts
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

// supabase/functions/_shared/waTemplates.ts
function cleanButtons(list) {
  const out = [];
  for (const b of Array.isArray(list) ? list : []) {
    const text = String(b?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 25);
    const a = String(b?.action ?? "none");
    if (!text || out.some((x) => x.text.toLowerCase() === text.toLowerCase())) continue;
    const templateId = String(b?.templateId ?? "");
    if (a === "template" && /^[0-9a-f-]{36}$/i.test(templateId)) out.push({ text, action: "template", templateId });
    else out.push({ text, action: a === "review" || a === "feedback" || a === "second" ? a : "none" });
    if (out.length === 3) break;
  }
  return out;
}
async function approvedTemplates(admin, businessId, chosen = {}) {
  const { data } = await admin.from("whatsapp_templates").select("id, business_id, kind, name, language, params, is_default, buttons").eq("status", "approved").order("created_at", { ascending: false }).limit(500);
  const rows = data ?? [];
  const as = (r) => ({ name: r.name, language: r.language, params: r.params ?? [], buttons: cleanButtons(r.buttons) });
  const out = {};
  const pickedInitial = chosen.initial ? rows.find((r) => r.id === chosen.initial && r.kind === "initial") : void 0;
  const pickedFollow = chosen.followup ? rows.find((r) => r.id === chosen.followup && r.kind === "followup") : void 0;
  const own = rows.filter((r) => r.business_id === businessId);
  const initial = pickedInitial ?? rows.find((r) => r.kind === "initial" && r.is_default) ?? own.find((r) => r.kind === "initial");
  if (initial) out.initial = as(initial);
  const pickedSecond = chosen.second ? rows.find((r) => r.id === chosen.second && r.kind === "initial_image") : void 0;
  const second = pickedSecond ?? rows.find((r) => r.kind === "initial_image" && r.is_default) ?? own.find((r) => r.kind === "initial_image");
  if (second) out.initial_image = as(second);
  const defaultFollow = rows.find((r) => r.kind === "followup" && r.is_default);
  const follow = pickedFollow ?? defaultFollow ?? own.find((r) => r.kind === "followup");
  if (follow) out.followup = as(follow);
  return out;
}
async function defaultFollowUp(admin, kind = "followup") {
  const { data } = await admin.from("whatsapp_templates").select("name, language, params, buttons").eq("kind", kind).eq("status", "approved").eq("is_default", true).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data ? { name: data.name, language: data.language, params: data.params ?? [], buttons: cleanButtons(data.buttons) } : null;
}
async function templateById(admin, id) {
  const { data } = await admin.from("whatsapp_templates").select("name, language, params, buttons").eq("id", id).eq("status", "approved").maybeSingle();
  return data ? { name: data.name, language: data.language, params: data.params ?? [], buttons: cleanButtons(data.buttons) } : null;
}

// supabase/functions/_shared/email.ts
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
var esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function reviewEmailHtml(opts) {
  const { businessName, message, link, imageUrl } = opts;
  const linkHtml = `<a href="${esc(link)}" style="color:#7c3aed;font-weight:600">Leave a review</a>`;
  const body = message.split(link).map((part) => esc(part).replace(/\n/g, "<br>")).join(linkHtml);
  return `<!DOCTYPE html><html><body style="margin:0;background:#f6f5fa;font-family:Arial,Helvetica,sans-serif;color:#1f1b2e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f5fa;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden">
${imageUrl ? `<tr><td><img src="${esc(imageUrl)}" alt="" width="520" style="display:block;width:100%;height:auto;border:0"></td></tr>` : ""}
<tr><td style="padding:28px 28px 8px;font-size:16px;line-height:1.6">${body}</td></tr>
<tr><td align="center" style="padding:16px 28px 32px">
<a href="${esc(link)}" style="display:inline-block;background:#7c3aed;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:14px 32px;border-radius:10px">Leave a review</a>
</td></tr>
<tr><td style="padding:0 28px 24px;font-size:12px;color:#8a8597;text-align:center">${esc(businessName)}</td></tr>
</table></td></tr></table></body></html>`;
}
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
async function sendMsg91Email(cfg, msg) {
  try {
    const res = await fetch("https://control.msg91.com/api/v5/email/send", {
      method: "POST",
      headers: { authkey: cfg.authKey, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        recipients: [
          {
            to: [{ name: msg.toName || msg.to, email: msg.to }],
            // The MSG91 subject is "Hi {{name}}, {{subject}}" (MSG91 needs some fixed text in the subject),
            // so the subject continues the sentence: "Hi Ravi, how was your visit to …?"
            variables: {
              subject: msg.subject.charAt(0).toLowerCase() + msg.subject.slice(1),
              name: msg.toName.trim() || "there",
              message: msg.text,
              link: msg.link,
              business: msg.fromName
            }
          }
        ],
        from: { name: msg.fromName.replace(/["\r\n]/g, "").trim() || "Reviews", email: cfg.from },
        domain: cfg.domain,
        template_id: cfg.template
      }),
      signal: AbortSignal.timeout(2e4)
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body?.hasError || body?.status === "fail") {
      const err = body?.errors ? JSON.stringify(body.errors) : body?.message ?? `HTTP ${res.status}`;
      return { ok: false, error: `MSG91 email: ${err}` };
    }
    return { ok: true, id: String(body?.data?.unique_id ?? body?.data?.thread_id ?? "") };
  } catch (e) {
    return { ok: false, error: `MSG91 email: ${e instanceof Error ? e.message : String(e)}` };
  }
}

// supabase/functions/_shared/send.ts
function enabledChannels(m) {
  const c = m.channels;
  if (!c) return { whatsapp: true, sms: false, email: false };
  return { whatsapp: c.whatsapp === true, sms: c.sms === true, email: c.email === true };
}
var env = (k) => Deno.env.get(k) ?? "";
async function loadChannels(admin, businessId) {
  const { data: row } = await admin.from("business_channels").select("*").eq("business_id", businessId).maybeSingle();
  const pick = (col, key, fallback = "") => row?.[col] || env(key) || fallback;
  const waId = pick("whatsapp_phone_number_id", "WHATSAPP_PHONE_NUMBER_ID");
  const waToken = pick("whatsapp_access_token", "WHATSAPP_ACCESS_TOKEN");
  const msgKey = env("MSG91_AUTH_KEY");
  const smsInitial = pick("msg91_sms_template_initial", "MSG91_SMS_TEMPLATE_INITIAL", "6b02bf24e1174c82ca0e0792");
  const gmailUser = env("GMAIL_USER");
  const gmailPass = env("GMAIL_APP_PASSWORD").replace(/\s/g, "");
  return {
    whatsapp: waId && waToken ? {
      phoneNumberId: waId,
      token: waToken,
      initial: pick("whatsapp_template_initial", "WHATSAPP_TEMPLATE_INITIAL", "review_request"),
      initialImage: pick("whatsapp_template_initial_image", "WHATSAPP_TEMPLATE_INITIAL_IMAGE", "review_request_image"),
      followUp: pick("whatsapp_template_followup", "WHATSAPP_TEMPLATE_FOLLOWUP", "review_followup"),
      lang: pick("whatsapp_template_lang", "WHATSAPP_TEMPLATE_LANG", "en"),
      version: env("WHATSAPP_API_VERSION") || "v23.0"
    } : null,
    sms: msgKey && smsInitial ? { authKey: msgKey, initial: smsInitial, followUp: pick("msg91_sms_template_followup", "MSG91_SMS_TEMPLATE_FOLLOWUP", "6b02be340483eded070eb952") } : null,
    // MSG91 Email when its domain, sender and template are set; otherwise Gmail
    email: msgKey && env("MSG91_EMAIL_DOMAIN") && env("MSG91_EMAIL_FROM") && env("MSG91_EMAIL_TEMPLATE") ? { kind: "msg91", authKey: msgKey, domain: env("MSG91_EMAIL_DOMAIN"), from: env("MSG91_EMAIL_FROM"), template: env("MSG91_EMAIL_TEMPLATE") } : gmailUser && gmailPass ? { user: gmailUser, pass: gmailPass, from: env("GMAIL_FROM") || void 0 } : null
  };
}
function fill(template, vars) {
  return template.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
}
function emailSubject(kind, m, firstName, businessName) {
  const custom = m.mode === "custom" ? (kind === "follow_up" ? m.emailFollowUpSubject : m.emailSubject)?.trim() : "";
  if (custom) return fill(custom, { first_name: firstName, business_name: businessName, owner_name: m.ownerFirstName ?? "", reception_name: m.receptionName || businessName });
  return kind === "follow_up" ? `A quick reminder from ${businessName}` : `How was your visit to ${businessName}?`;
}
function buildText(kind, m, firstName, businessName, link) {
  const vars = { first_name: firstName, business_name: businessName, owner_name: m.ownerFirstName ?? "", reception_name: m.receptionName || businessName, review_link: link };
  if (m.mode === "custom") {
    return fill(kind === "follow_up" ? m.customFollowUp || m.customMessage || "" : m.customMessage || "", vars);
  }
  return kind === "follow_up" ? `Hey ${firstName}, just wanted to quickly follow up. We'd really appreciate your feedback! ${link}` : `Hey ${firstName}, we hope you enjoyed your experience with ${businessName}! Would you mind taking a moment to leave a review? Here's the link: ${link}`;
}
async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return {};
  }
}
async function sendWhatsApp(ch, to, template, params, headerImage, lang, buttonPayloads = []) {
  const components = [];
  if (headerImage) components.push({ type: "header", parameters: [{ type: "image", image: { link: headerImage } }] });
  components.push({ type: "body", parameters: params.map((text) => ({ type: "text", text })) });
  buttonPayloads.forEach(
    (payload, i) => components.push({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload }] })
  );
  let res;
  try {
    res = await fetch(`https://graph.facebook.com/${ch.version}/${ch.phoneNumberId}/messages`, {
      signal: AbortSignal.timeout(25e3),
      method: "POST",
      headers: { Authorization: `Bearer ${ch.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "template",
        template: {
          name: template,
          language: { code: lang || ch.lang },
          components
        }
      })
    });
  } catch (e) {
    const timedOut = e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError");
    return { ok: false, error: timedOut ? `WhatsApp did not answer in 25 s (photo: ${headerImage ?? "none"})` : `WhatsApp request failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  const body = await readJson(res);
  const id = body.messages?.[0]?.id;
  if (!res.ok || !id) {
    const err = body.error;
    return { ok: false, error: err?.message ?? `WhatsApp HTTP ${res.status}` };
  }
  return { ok: true, id };
}
function smsVars(firstName, businessName, link) {
  const cut = (v) => Array.from(v).slice(0, 30).join("");
  let code = "";
  try {
    const u = new URL(link);
    code = u.searchParams.get("t") || u.searchParams.get("b") || "";
  } catch {
  }
  const room = code.includes("-") ? 0 : 30 - code.length - 1;
  const slug = room >= 3 ? businessName.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, room) : "";
  return {
    name: cut(firstName),
    business: cut(businessName),
    token: cut(slug && code ? `${slug}-${code}` : code)
  };
}
function smsWindowOpen(now = /* @__PURE__ */ new Date()) {
  const ist = new Date(now.getTime() + 330 * 6e4);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return mins >= 10 * 60 && mins < 21 * 60;
}
async function sendSms(ch, to, templateId, vars) {
  const res = await fetch("https://control.msg91.com/api/v5/flow", {
    method: "POST",
    headers: { authkey: ch.authKey, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      template_id: templateId,
      realTimeResponse: "1",
      recipients: [{ mobiles: to.replace(/\D/g, ""), ...vars }]
      // country code, no '+'
    })
  });
  const raw = await res.text();
  let body = {};
  try {
    body = JSON.parse(raw);
  } catch {
    body = { message: raw };
  }
  if (!res.ok || body.type === "error" || body.status === "fail" || body.status === "failed") {
    return { ok: false, error: `MSG91: ${typeof body.message === "string" ? body.message : raw.slice(0, 300)}` };
  }
  return { ok: true, id: String(body.message ?? body.request_id ?? "") };
}
function withTitle(firstName, gender) {
  if (gender === "male") return `${firstName} Sir`;
  if (gender === "female") return `${firstName} Ma'am`;
  return firstName;
}
var MONTHLY_LIMITS = { whatsapp: 500, sms: 100, email: 100 };
async function deliver(given) {
  const typedBusiness = given.messaging.businessName?.trim();
  const typedReception = given.messaging.receptionName?.trim();
  const input = {
    ...given,
    businessName: typedBusiness || given.businessName,
    messaging: { ...given.messaging, receptionName: typedReception || given.messaging.receptionName }
  };
  const ch = await loadChannels(input.admin, input.businessId);
  const isFollow = input.kind === "follow_up";
  const text = buildText(input.kind, input.messaging, input.firstName, input.businessName, input.link);
  const on = input.only ? { whatsapp: input.only === "whatsapp", sms: input.only === "sms", email: input.only === "email" } : enabledChannels(input.messaging);
  const full = [];
  if (input.kind !== "test") {
    for (const c of ["whatsapp", "sms", "email"]) {
      if (!on[c]) continue;
      const { data: used } = await input.admin.rpc("channel_requests_this_month", { p_business: input.businessId, p_channel: c });
      if (Number(used ?? 0) >= MONTHLY_LIMITS[c]) {
        on[c] = false;
        full.push(c);
      }
    }
  }
  const attempts = [];
  if (input.phone && on.whatsapp && ch.whatsapp) {
    const wa = ch.whatsapp;
    const photo = input.imageUrl;
    const waFollow = isFollow && !input.waText;
    let template = photo ? wa.initialImage : waFollow ? wa.followUp : wa.initial;
    const waName = input.messaging.useTitle === false ? input.firstName : withTitle(input.firstName, input.gender);
    let params = [waName, input.businessName, input.link];
    const header = photo;
    let lang;
    let payloads = [];
    const values = {
      first_name: waName,
      review_link: input.link,
      business_name: input.businessName,
      owner_name: input.messaging.ownerFirstName || input.businessName,
      reception_name: input.messaging.receptionName || input.businessName
    };
    const chosen = input.templateId ? await templateById(input.admin, input.templateId) : null;
    const pick = chosen ? chosen : input.messaging.waMode === "custom" ? (await approvedTemplates(input.admin, input.businessId, {
      initial: input.messaging.waTemplateId,
      second: input.messaging.waSecondTemplateId,
      followup: input.messaging.waFollowUpTemplateId
    }))[photo ? "initial_image" : waFollow ? "followup" : "initial"] : await defaultFollowUp(input.admin, photo ? "initial_image" : waFollow ? "followup" : "initial");
    if (pick) {
      template = pick.name;
      lang = pick.language;
      params = pick.params.map((p) => values[p] ?? "");
      payloads = pick.buttons.map((b) => `lo|${input.businessId}|${input.contactId ?? "-"}|${b.action === "template" ? `template:${b.templateId}` : b.action}`);
    }
    const what = photo ? "photo message" : waFollow ? "follow-up" : "first (text) message";
    attempts.push({
      channel: "whatsapp",
      recipient: input.phone,
      run: async () => pick ? await sendWhatsApp(wa, input.phone, template, params, header, lang, payloads) : { ok: false, error: `No approved WhatsApp template for the ${what}. Set one in Messaging \u2192 Template library.` }
    });
  }
  if (input.phone && on.sms && ch.sms) {
    const sms = ch.sms;
    attempts.push({
      channel: "sms",
      recipient: input.phone,
      run: async () => input.messaging.smsTiming !== "now" && !smsWindowOpen() ? { ok: false, error: "SMS not sent: promotional SMS only go out 10 AM\u20139 PM" } : await sendSms(sms, input.phone, isFollow ? sms.followUp : sms.initial, smsVars(input.messaging.useTitle === false ? input.firstName : withTitle(input.firstName, input.gender), input.businessName, input.smsLink ?? input.link))
    });
  }
  if (input.email && on.email && ch.email) {
    const em = ch.email;
    attempts.push({
      channel: "email",
      recipient: input.email,
      run: () => {
        const subject = emailSubject(input.kind, input.messaging, input.firstName, input.businessName);
        return "kind" in em ? sendMsg91Email(em, { to: input.email, toName: input.firstName, fromName: input.businessName, subject, text, link: input.link }) : sendGmail(em, {
          to: input.email,
          fromName: input.businessName,
          subject,
          text,
          // Emails never carry the photo (WhatsApp only)
          html: reviewEmailHtml({ businessName: input.businessName, message: text, link: input.link })
        });
      }
    });
  }
  if (attempts.length === 0 && full.length) {
    const label = full.map((c) => `${c === "whatsapp" ? "WhatsApp" : c === "sms" ? "SMS" : "Email"} (${MONTHLY_LIMITS[c]})`).join(", ");
    return { ok: false, limitReached: true, error: `Monthly limit reached for ${label}` };
  }
  if (attempts.length === 0) {
    const missing = [
      on.whatsapp && input.phone && !ch.whatsapp && "WhatsApp",
      on.sms && input.phone && !ch.sms && "SMS",
      on.email && input.email && !ch.email && "Email"
    ].filter(Boolean);
    if (input.only === "email" && !input.email) return { ok: false, noChannel: true, error: "Enter an email address to test email" };
    if (input.only && input.only !== "email" && !input.phone) return { ok: false, noChannel: true, error: "Enter a phone number to test WhatsApp or SMS" };
    return {
      ok: false,
      noChannel: true,
      error: missing.length ? `${missing.join(", ")} not connected yet` : "No channel turned on for this contact (Messaging page: WhatsApp / SMS / Email)"
    };
  }
  let lastError = "";
  const sentOn = [];
  for (const a of attempts) {
    let result;
    try {
      result = await a.run();
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    await input.admin.from("messages").insert({
      business_id: input.businessId,
      contact_id: input.contactId,
      channel: a.channel,
      kind: input.kind,
      status: result.ok ? "sent" : "failed",
      recipient: a.recipient,
      provider_message_id: result.id || null,
      error: result.error ?? null,
      sent_at: result.ok ? (/* @__PURE__ */ new Date()).toISOString() : null
    });
    if (result.ok) sentOn.push(a.channel);
    else lastError = `${a.channel === "whatsapp" ? "WhatsApp" : a.channel === "sms" ? "SMS" : "Email"}: ${result.error ?? "Unknown error"}`;
  }
  if (sentOn.length) return { ok: true, channel: sentOn[0], channels: sentOn, error: lastError || void 0 };
  return { ok: false, error: lastError };
}

// supabase/functions/_shared/reviewImage.ts
var RENDER_VERSION = "2";
function photoVersion(photoUrl) {
  let h = 2166136261;
  for (const c of `${RENDER_VERSION}|${photoUrl ?? ""}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0).toString(36);
}
function contactImageUrl(token, photoUrl, gender, followUp) {
  return `${functionsUrl()}/review-image?t=${token}${followUp ? `&f=${followUp}` : ""}&v=${photoVersion(`${photoUrl ?? ""}|${gender ?? ""}`)}`;
}

// supabase/functions/_shared/sendContact.ts
var FOLLOW_UP_GAP_DAYS = Number(Deno.env.get("FOLLOW_UP_GAP_DAYS") ?? 3);
async function loadSendContext(admin, businessIds) {
  const linkBase = Deno.env.get("LINK_BASE_URL") || `${functionsUrl()}/r`;
  const nameBase = Deno.env.get("LINK_BASE_URL") ? linkBase.replace(/\/r\/?$/, "") : "";
  const slugs = /* @__PURE__ */ new Map();
  if (nameBase && businessIds.length) {
    const { data: bs } = await admin.from("businesses").select("id, review_slug").in("id", [...new Set(businessIds)]);
    for (const b of bs ?? []) if (b.review_slug) slugs.set(b.id, b.review_slug);
  }
  const pick = async (col) => {
    const { data, error } = await admin.from("whatsapp_templates").select("id").eq(col, true).eq("status", "approved").limit(1).maybeSingle();
    return !error && data ? data.id : null;
  };
  const [followUpPhotoId, resendPhotoId] = await Promise.all([pick("followup_photo"), pick("resend_photo")]);
  return { linkBase, nameBase, slugs, followUpPhotoId, resendPhotoId };
}
async function sendContact(admin, row, ctx, opts = {}) {
  const { linkBase, nameBase, slugs, followUpPhotoId, resendPhotoId } = ctx;
  const maxFollowUps = row.messaging?.followUpsEnabled === false ? 0 : Number(row.scheduling?.followUps ?? 2);
  const manual = row.send_kind === "initial" || row.send_kind === "follow_up" || row.send_kind === "second";
  const second = row.send_kind === "second";
  const kind = second ? "initial" : manual ? row.send_kind : row.requests_sent === 0 ? "initial" : "follow_up";
  const { data: fsRow, error: fsErr } = await admin.from("contacts").select("followups_sent").eq("id", row.contact_id).maybeSingle();
  const followUpsSent = !fsErr && fsRow ? Number(fsRow.followups_sent ?? 0) : Math.max(row.requests_sent - 1, 0);
  const hasRoundColumn = !fsErr;
  if (!manual && kind === "follow_up" && followUpsSent >= maxFollowUps) {
    await admin.from("contacts").update({ next_send_at: null }).eq("id", row.contact_id);
    return { status: "finished" };
  }
  const followUpNo = followUpsSent < 1 ? 1 : 2;
  const photoFollowUp = kind === "follow_up" && !second && !!followUpPhotoId;
  const resendId = resendPhotoId ?? (row.messaging?.waResendTemplateId ? String(row.messaging.waResendTemplateId) : null);
  const resend = second && !opts.newContact && !!resendId;
  if (second && !opts.newContact && !resendId) {
    const error = "No old-contacts template set (Messaging \u2192 Template library \u2192 Use for old contacts)";
    if (opts.instant) return { status: "failed", error };
    await admin.from("contacts").update({ next_send_at: null, send_kind: "" }).eq("id", row.contact_id);
    return { status: "failed", error };
  }
  const result = await deliver({
    admin,
    businessId: row.business_id,
    contactId: row.contact_id,
    kind,
    firstName: row.first_name,
    gender: row.gender,
    email: row.email,
    phone: row.phone,
    businessName: row.business_name,
    messaging: row.messaging ?? {},
    // Short link when the business has set its short code (r?t=sirmv-ab12), else the long token link
    link: slugs.get(row.business_id) && row.code ? `${nameBase}/${slugs.get(row.business_id)}/${row.code}` : row.short_code && row.code ? `${linkBase}?t=${row.short_code}-${row.code}` : `${linkBase}?t=${row.token}`,
    // SMS: the DLT template's fixed link format
    smsLink: row.short_code && row.code ? `${linkBase}?t=${row.short_code}-${row.code}` : `${linkBase}?t=${row.token}`,
    // Old contacts (already sent before) get the old-contacts photo template; a contact's very first send gets the
    // new-contacts one
    templateId: resend ? resendId : photoFollowUp ? followUpPhotoId : void 0,
    // Order when Personalized Image is on: 1st send = the photo message (photo with the customer's name + text),
    // then follow-ups (2nd, 3rd…). Off: 1st send = the text message, then follow-ups.
    // Manual "photo message" from Contacts always sends the photo — with the old-contacts template when one is set
    // (Messaging → Template library → Use for old contacts), since these contacts were added earlier.
    imageUrl: resend ? contactImageUrl(row.token, row.messaging?.resendImage || row.messaging?.imageDataUrl, row.messaging?.useTitle === false ? "" : row.gender, "r") : second || !manual && kind === "initial" && row.messaging?.personalizedImage ? contactImageUrl(row.token, row.messaging?.imageDataUrl, row.messaging?.useTitle === false ? "" : row.gender) : photoFollowUp ? contactImageUrl(
      row.token,
      (followUpNo === 1 ? row.messaging?.followUpImage1 : row.messaging?.followUpImage2) || row.messaging?.imageDataUrl,
      row.messaging?.useTitle === false ? "" : row.gender,
      followUpNo
    ) : void 0
  });
  const now = /* @__PURE__ */ new Date();
  if (result.ok) {
    const sent = row.requests_sent + 1;
    const roundFollowUps = kind === "initial" ? 0 : followUpsSent + 1;
    const open = row.status === "pending" || row.status === "sent";
    const gapHours = Number(row.scheduling?.followUpGapHours) > 0 ? Number(row.scheduling.followUpGapHours) : FOLLOW_UP_GAP_DAYS * 24;
    const next = open && roundFollowUps < maxFollowUps ? new Date(now.getTime() + gapHours * 36e5).toISOString() : null;
    await admin.from("contacts").update({
      requests_sent: sent,
      ...hasRoundColumn ? { followups_sent: roundFollowUps } : {},
      last_sent_at: now.toISOString(),
      next_send_at: next,
      send_kind: "",
      ...open ? { status: "sent" } : {}
    }).eq("id", row.contact_id);
    return { status: "sent" };
  } else {
    if (opts.instant) return { status: "failed", error: result.error ?? "Not sent" };
    let next = null;
    if (result.limitReached) {
      next = new Date(now.getTime() + 864e5).toISOString();
    } else if (!result.noChannel) {
      const since = new Date(now.getTime() - 864e5).toISOString();
      const { count } = await admin.from("messages").select("id", { count: "exact", head: true }).eq("contact_id", row.contact_id).eq("status", "failed").gte("created_at", since);
      if ((count ?? 0) < 3) next = new Date(now.getTime() + 36e5).toISOString();
    }
    await admin.from("contacts").update({ next_send_at: next, ...next ? {} : { send_kind: "" } }).eq("id", row.contact_id);
    return { status: "failed", error: result.error };
  }
}

// supabase/functions/send-now/index.ts
var CONCURRENCY = 5;
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in again" }, 401);
  const body = await req.json().catch(() => ({}));
  const { businessId, kind } = body;
  if (!businessId) return json({ error: "businessId is required" }, 400);
  if (kind !== "initial" && kind !== "second" && kind !== "follow_up") return json({ error: "kind must be initial, second or follow_up" }, 400);
  if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
  let contactIds = Array.isArray(body.contactIds) ? body.contactIds.map(String) : [];
  const fromForm = !contactIds.length;
  if (!contactIds.length && Array.isArray(body.phones) && body.phones.length) {
    const { data: biz } = await admin.from("businesses").select("country_code").eq("id", businessId).maybeSingle();
    for (const p of body.phones.slice(0, 50)) {
      const { data: norm } = await admin.rpc("normalize_phone", { p_phone: String(p), p_country: biz?.country_code ?? "91" });
      if (!norm) continue;
      const { data: hit } = await admin.from("contacts").select("id").eq("business_id", businessId).eq("phone", String(norm)).maybeSingle();
      if (hit) contactIds.push(hit.id);
    }
  }
  if (!contactIds.length) return json({ error: "Contact not found" }, 404);
  const [{ data: b, error: bErr }, { data: cs, error: cErr }] = await Promise.all([
    admin.from("businesses").select("id, name, review_link, short_code, messaging, scheduling").eq("id", businessId).maybeSingle(),
    admin.from("contacts").select("id, first_name, gender, status, email, phone, token, code, requests_sent, do_not_contact").eq("business_id", businessId).in("id", contactIds.slice(0, 200))
  ]);
  if (bErr || !b) return json({ error: bErr?.message ?? "Business not found" }, 404);
  if (cErr) return json({ error: cErr.message }, 500);
  const ctx = await loadSendContext(admin, [businessId]);
  const results = [];
  const one = async (c) => {
    const name = String(c.first_name ?? "");
    if (!name.trim()) return void results.push({ contactId: String(c.id), name: String(c.phone || "Contact"), status: "failed", error: "No name yet. Add the name first" });
    if (c.do_not_contact) return void results.push({ contactId: String(c.id), name, status: "failed", error: "On the Do Not Contact list" });
    const row = {
      contact_id: String(c.id),
      business_id: businessId,
      first_name: name,
      gender: String(c.gender ?? ""),
      send_kind: kind,
      status: String(c.status ?? "pending"),
      email: String(c.email ?? ""),
      phone: String(c.phone ?? ""),
      token: String(c.token ?? ""),
      code: c.code ?? null,
      short_code: b.short_code ?? null,
      requests_sent: Number(c.requests_sent ?? 0),
      business_name: String(b.name ?? ""),
      review_link: String(b.review_link ?? ""),
      messaging: b.messaging ?? {},
      scheduling: b.scheduling ?? {}
    };
    try {
      const r = await sendContact(admin, row, ctx, { instant: true, newContact: fromForm });
      results.push({ contactId: row.contact_id, name, status: r.status === "sent" ? "sent" : "failed", ...r.error ? { error: r.error } : {} });
    } catch (e) {
      console.error("send-now", row.contact_id, e);
      results.push({ contactId: row.contact_id, name, status: "failed", error: e instanceof Error ? e.message : String(e) });
    }
  };
  const list = cs ?? [];
  for (let i = 0; i < list.length; i += CONCURRENCY) await Promise.all(list.slice(i, i + CONCURRENCY).map(one));
  return json({ results });
});
