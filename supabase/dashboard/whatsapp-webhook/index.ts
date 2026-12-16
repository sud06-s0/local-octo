// supabase/dashboard/whatsapp-webhook/index.ts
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

// supabase/functions/_shared/http.ts
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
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
  if (custom) return fill(custom, { first_name: firstName, business_name: businessName, owner_name: m.ownerFirstName ?? "", reception_name: m.receptionName || m.ownerFirstName || businessName });
  return kind === "follow_up" ? `A quick reminder from ${businessName}` : `How was your visit to ${businessName}?`;
}
function buildText(kind, m, firstName, businessName, link) {
  const vars = { first_name: firstName, business_name: businessName, owner_name: m.ownerFirstName ?? "", reception_name: m.receptionName || m.ownerFirstName || businessName, review_link: link };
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
      reception_name: input.messaging.receptionName || input.messaging.ownerFirstName || input.businessName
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
var LATIN = /^[\x20-\x7E -ÿ‘-”]+$/;
function labelText(firstName, gender) {
  const name = (firstName || "").trim().split(/\s+/)[0] ?? "";
  if (!(name && name.length <= 22 && LATIN.test(name))) return "Thank you!";
  const title = gender === "male" ? " Sir" : gender === "female" ? " Ma'am" : "";
  return `${name}${title}!`;
}
async function sign(value) {
  const secret = Deno.env.get("IMAGE_SIGNING_SECRET") || Deno.env.get("CRON_SECRET") || "change-me";
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return [...new Uint8Array(sig)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}
var RENDER_VERSION = "2";
function photoVersion(photoUrl) {
  let h = 2166136261;
  for (const c of `${RENDER_VERSION}|${photoUrl ?? ""}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0).toString(36);
}
function contactImageUrl(token, photoUrl, gender, followUp) {
  return `${functionsUrl()}/review-image?t=${token}${followUp ? `&f=${followUp}` : ""}&v=${photoVersion(`${photoUrl ?? ""}|${gender ?? ""}`)}`;
}
async function testImageUrl(businessId, name, photoUrl) {
  const n = labelText(name).replace(/!$/, "");
  return `${functionsUrl()}/review-image?b=${businessId}&n=${encodeURIComponent(n)}&s=${await sign(`${businessId}:${n}`)}&v=${photoVersion(photoUrl)}`;
}

// supabase/functions/whatsapp-webhook/index.ts
var STOP_WORDS = /^\s*(stop|unsubscribe|cancel|opt\s?out|end|quit)\s*$/i;
var STATUS_MAP = { sent: "sent", delivered: "delivered", read: "read", failed: "failed" };
var TEMPLATE_MAP = { APPROVED: "approved", REJECTED: "rejected", PAUSED: "paused", DISABLED: "disabled", PENDING: "pending" };
async function validSignature(raw, header) {
  const secret = Deno.env.get("WHATSAPP_APP_SECRET");
  if (!secret) return true;
  if (!header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return safeEqual(hex, header.slice(7));
}
async function handleButton(admin, from, payload, label, profileName = "") {
  const [, businessId, contactId, rawAction] = payload.split("|");
  if (!/^[0-9a-f-]{36}$/i.test(businessId ?? "")) return;
  const { data: biz } = await admin.from("businesses").select("id, name, short_code, review_slug, public_key, messaging, scheduling").eq("id", businessId).maybeSingle();
  if (!biz) return;
  const messaging = biz.messaging ?? {};
  const name = messaging.businessName || biz.name;
  const templateId = rawAction?.startsWith("template:") ? rawAction.slice(9) : "";
  let action = templateId ? "template" : rawAction;
  const linkBase = Deno.env.get("LINK_BASE_URL") || `${functionsUrl()}/r`;
  let c = null;
  if (/^[0-9a-f-]{36}$/i.test(contactId ?? "")) {
    const { data } = await admin.from("contacts").select("id, first_name, gender, email, phone, token, code, requests_sent, status").eq("id", contactId).eq("business_id", businessId).maybeSingle();
    if (data && data.phone === from) c = data;
  }
  const nameBase = Deno.env.get("LINK_BASE_URL") ? linkBase.replace(/\/r\/?$/, "") : "";
  const smsLink = c ? biz.short_code && c.code ? `${linkBase}?t=${biz.short_code}-${c.code}` : `${linkBase}?t=${c.token}` : void 0;
  const link = c ? nameBase && biz.review_slug && c.code ? `${nameBase}/${biz.review_slug}/${c.code}` : biz.short_code && c.code ? `${linkBase}?t=${biz.short_code}-${c.code}` : `${linkBase}?t=${c.token}` : nameBase && biz.review_slug ? `${nameBase}/${biz.review_slug}` : biz.public_key ? `${(Deno.env.get("APP_URL") || "https://review.localocto.com").replace(/\/+$/, "")}/review?b=${biz.public_key}` : "";
  if (c) {
    const patch = { reply_text: label.slice(0, 60), replied_at: (/* @__PURE__ */ new Date()).toISOString() };
    if (action === "feedback") patch.next_send_at = null;
    await admin.from("contacts").update(patch).eq("id", c.id);
  }
  if (action === "none") return;
  if (action === "second" && !c) {
    const firstName = profileName.split(/\s+/)[0] || "there";
    const result = await deliver({
      admin,
      businessId,
      contactId: null,
      kind: "test",
      firstName,
      email: "",
      phone: from,
      businessName: name,
      messaging,
      link,
      smsLink,
      imageUrl: await testImageUrl(businessId, firstName, messaging.imageDataUrl),
      only: "whatsapp"
    });
    if (!result.ok) console.error("button test send", result.error);
    return;
  }
  if ((action === "second" || action === "template") && c) {
    let imageUrl;
    if (action === "second" || (await admin.from("whatsapp_templates").select("kind").eq("id", templateId).maybeSingle()).data?.kind === "initial_image") {
      imageUrl = contactImageUrl(c.token, messaging.imageDataUrl, messaging.useTitle === false ? "" : c.gender);
    }
    const result = await deliver({
      admin,
      businessId,
      contactId: c.id,
      kind: "follow_up",
      firstName: c.first_name,
      gender: c.gender ?? "",
      email: c.email ?? "",
      phone: c.phone,
      businessName: name,
      messaging,
      link,
      smsLink,
      imageUrl,
      only: "whatsapp",
      templateId: action === "template" ? templateId : void 0
    });
    if (!result.ok) console.error("button template send", result.error);
    return;
  }
  if (action === "template" || !link) return;
  const hi = c?.first_name ? ` ${c.first_name}` : "";
  const body = action === "review" ? `Thank you${hi}! Please share your review here: ${link}` : `Thank you for telling us${hi}. Please let us know what went wrong here. It goes only to the ${name} team: ${link}`;
  const ch = (await loadChannels(admin, businessId)).whatsapp;
  if (!ch) return;
  const res = await fetch(`https://graph.facebook.com/${ch.version}/${ch.phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ch.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: from, type: "text", text: { preview_url: true, body } })
  });
  if (!res.ok) console.error("button reply send", res.status, (await res.text()).slice(0, 300));
}
Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === Deno.env.get("WHATSAPP_VERIFY_TOKEN");
    return ok ? new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 }) : new Response("Forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const raw = await req.text();
  if (!await validSignature(raw, req.headers.get("x-hub-signature-256"))) return new Response("Bad signature", { status: 401 });
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response("ok", { status: 200 });
  }
  const admin = adminClient();
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      if (change.field === "message_template_status_update" && value.message_template_id) {
        const status = TEMPLATE_MAP[(value.event ?? "").toUpperCase()];
        if (status) {
          const id = String(value.message_template_id).replace(/\D/g, "");
          const name = /^[a-z0-9_]+$/.test(value.message_template_name ?? "") ? value.message_template_name : "";
          await admin.from("whatsapp_templates").update({ status, meta_template_id: id, reason: value.reason && value.reason !== "NONE" ? value.reason : null }).or(name ? `meta_template_id.eq.${id},name.eq.${name}` : `meta_template_id.eq.${id}`);
        }
        continue;
      }
      for (const s of value.statuses ?? []) {
        const status = STATUS_MAP[s.status];
        if (!status) continue;
        await admin.from("messages").update({ status, error: s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? null }).eq("provider_message_id", s.id);
      }
      for (const m of value.messages ?? []) {
        const text = m.text?.body ?? m.button?.text ?? "";
        if (m.button?.payload?.startsWith("lo|")) {
          const profile = (value.contacts ?? []).find((x) => x.wa_id === m.from)?.profile?.name ?? "";
          await handleButton(admin, m.from, m.button.payload, m.button.text ?? "", profile).catch((e) => console.error("button reply", String(e)));
          continue;
        }
        if (!STOP_WORDS.test(text)) continue;
        let query = admin.from("contacts").update({ do_not_contact: true, status: "stopped", next_send_at: null, stopped_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("phone", m.from);
        const phoneId = value.metadata?.phone_number_id;
        if (phoneId) {
          const { data: owners } = await admin.from("business_channels").select("business_id").eq("whatsapp_phone_number_id", phoneId);
          if (owners && owners.length) query = query.in("business_id", owners.map((o) => o.business_id));
        }
        await query;
      }
    }
  }
  return new Response("ok", { status: 200 });
});
