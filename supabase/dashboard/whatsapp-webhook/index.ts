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

// supabase/functions/_shared/email.ts
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";

// supabase/functions/_shared/send.ts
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
async function handleButton(admin, from, payload, label) {
  const [, businessId, contactId, action] = payload.split("|");
  if (!/^[0-9a-f-]{36}$/i.test(businessId ?? "")) return;
  const { data: biz } = await admin.from("businesses").select("id, name, short_code, public_key, messaging").eq("id", businessId).maybeSingle();
  if (!biz) return;
  const name = biz.messaging?.businessName || biz.name;
  let firstName = "";
  let link = "";
  const linkBase = Deno.env.get("LINK_BASE_URL") || `${functionsUrl()}/r`;
  if (/^[0-9a-f-]{36}$/i.test(contactId ?? "")) {
    const { data: c } = await admin.from("contacts").select("id, first_name, token, code, phone").eq("id", contactId).eq("business_id", businessId).maybeSingle();
    if (c && c.phone === from) {
      firstName = c.first_name || "";
      link = biz.short_code && c.code ? `${linkBase}?t=${biz.short_code}-${c.code}` : `${linkBase}?t=${c.token}`;
      const patch = { reply_text: label.slice(0, 60), replied_at: (/* @__PURE__ */ new Date()).toISOString() };
      if (action === "feedback") patch.next_send_at = null;
      await admin.from("contacts").update(patch).eq("id", c.id);
    }
  }
  if (!link && biz.public_key) link = `${(Deno.env.get("APP_URL") || "https://review.localocto.com").replace(/\/+$/, "")}/review?b=${biz.public_key}`;
  if (action === "none" || !link) return;
  const hi = firstName ? ` ${firstName}` : "";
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
          await handleButton(admin, m.from, m.button.payload, m.button.text ?? "").catch((e) => console.error("button reply", String(e)));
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
