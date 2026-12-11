// supabase/functions/_shared/email.ts
// Review-request emails through MSG91 Email (when MSG91_EMAIL_DOMAIN + MSG91_EMAIL_FROM + MSG91_EMAIL_TEMPLATE are set)
// or Google Workspace (Gmail SMTP, port 465 — Edge Functions block ports 25 and 587).
// MSG91: the template (created in MSG91 → Email → Templates) has the subject "Hi {{name}}, {{subject}}" and uses
// {{message}}, {{link}} and {{business}} in the body; the MSG91_AUTH_KEY already used for SMS is reused.
// Secrets: GMAIL_USER + GMAIL_APP_PASSWORD = the account that signs in (Google Account → Security → App passwords).
// Optional GMAIL_FROM = a different address customers see (e.g. reviews@localocto.com). It must be added to that
// account in Gmail → Settings → Accounts → "Send mail as" (or as a Workspace alias), otherwise Gmail uses GMAIL_USER.
// The sender name shown to the customer is the business name.

import { SMTPClient } from 'https://deno.land/x/denomailer@1.6.0/mod.ts'

export interface GmailConfig {
  user: string
  pass: string
  /** address shown as the sender; defaults to user */
  from?: string
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Email body: optional photo, the message (its link shown as "Leave a review"), and a big button. */
export function reviewEmailHtml(opts: { businessName: string; message: string; link: string; imageUrl?: string }): string {
  const { businessName, message, link, imageUrl } = opts
  const linkHtml = `<a href="${esc(link)}" style="color:#7c3aed;font-weight:600">Leave a review</a>`
  const body = message
    .split(link)
    .map((part) => esc(part).replace(/\n/g, '<br>'))
    .join(linkHtml)
  return `<!DOCTYPE html><html><body style="margin:0;background:#f6f5fa;font-family:Arial,Helvetica,sans-serif;color:#1f1b2e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f5fa;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden">
${imageUrl ? `<tr><td><img src="${esc(imageUrl)}" alt="" width="520" style="display:block;width:100%;height:auto;border:0"></td></tr>` : ''}
<tr><td style="padding:28px 28px 8px;font-size:16px;line-height:1.6">${body}</td></tr>
<tr><td align="center" style="padding:16px 28px 32px">
<a href="${esc(link)}" style="display:inline-block;background:#7c3aed;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:14px 32px;border-radius:10px">Leave a review</a>
</td></tr>
<tr><td style="padding:0 28px 24px;font-size:12px;color:#8a8597;text-align:center">${esc(businessName)}</td></tr>
</table></td></tr></table></body></html>`
}

export async function sendGmail(
  cfg: GmailConfig,
  msg: { to: string; fromName: string; subject: string; text: string; html: string; replyTo?: string },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  const client = new SMTPClient({
    connection: { hostname: 'smtp.gmail.com', port: 465, tls: true, auth: { username: cfg.user, password: cfg.pass } },
  })
  try {
    // Quotes keep commas etc. in the business name from breaking the From header
    const name = msg.fromName.replace(/["\r\n]/g, '').trim() || 'Reviews'
    await client.send({ from: `"${name}" <${cfg.from || cfg.user}>`, to: msg.to, subject: msg.subject, content: msg.text, html: msg.html, ...(msg.replyTo ? { replyTo: msg.replyTo } : {}) })
    return { ok: true, id: '' }
  } catch (e) {
    return { ok: false, error: `Gmail: ${e instanceof Error ? e.message : String(e)}` }
  } finally {
    try {
      await client.close()
    } catch {
      /* already closed */
    }
  }
}

export interface Msg91EmailConfig {
  kind: 'msg91'
  authKey: string
  /** verified MSG91 sending domain, e.g. mail.localocto.com */
  domain: string
  /** sender address on that domain, e.g. reviews@mail.localocto.com */
  from: string
  /** MSG91 email template ID (slug) */
  template: string
}

export async function sendMsg91Email(
  cfg: Msg91EmailConfig,
  msg: { to: string; toName: string; fromName: string; subject: string; text: string; link: string },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  try {
    const res = await fetch('https://control.msg91.com/api/v5/email/send', {
      method: 'POST',
      headers: { authkey: cfg.authKey, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        recipients: [
          {
            to: [{ name: msg.toName || msg.to, email: msg.to }],
            // The MSG91 subject is "Hi {{name}}, {{subject}}" (MSG91 needs some fixed text in the subject),
            // so the subject continues the sentence: "Hi Ravi, how was your visit to …?"
            variables: {
              subject: msg.subject.charAt(0).toLowerCase() + msg.subject.slice(1),
              name: msg.toName.trim() || 'there',
              message: msg.text,
              link: msg.link,
              business: msg.fromName,
            },
          },
        ],
        from: { name: msg.fromName.replace(/["\r\n]/g, '').trim() || 'Reviews', email: cfg.from },
        domain: cfg.domain,
        template_id: cfg.template,
      }),
      signal: AbortSignal.timeout(20_000),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || body?.hasError || body?.status === 'fail') {
      const err = body?.errors ? JSON.stringify(body.errors) : body?.message ?? `HTTP ${res.status}`
      return { ok: false, error: `MSG91 email: ${err}` }
    }
    return { ok: true, id: String(body?.data?.unique_id ?? body?.data?.thread_id ?? '') }
  } catch (e) {
    return { ok: false, error: `MSG91 email: ${e instanceof Error ? e.message : String(e)}` }
  }
}

