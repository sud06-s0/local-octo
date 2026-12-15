// supabase/dashboard/r/index.ts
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

// supabase/functions/r/index.ts
var BOT = /bot|crawler|spider|preview|facebookexternalhit|whatsapp|slack|telegram|discord|skype|linkedin/i;
function toReviewPage(token) {
  const appUrl = (Deno.env.get("REVIEW_PAGE_URL") || Deno.env.get("APP_URL") || "https://review.localocto.com").replace(/\/+$/, "");
  return new Response(null, { status: 302, headers: { Location: `${appUrl}/review?t=${encodeURIComponent(token)}`, "Cache-Control": "no-store" } });
}
var reviewBase = () => (Deno.env.get("REVIEW_PAGE_URL") || "").replace(/\/+$/, "");
async function slugOf(admin, by, value) {
  if (!reviewBase()) return "";
  const { data, error } = await admin.from("businesses").select("review_slug").eq(by, value).maybeSingle();
  return error ? "" : String(data?.review_slug ?? "");
}
var go = (url) => new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
Deno.serve(async (req) => {
  const raw = (new URL(req.url).searchParams.get("t") ?? "").trim().toLowerCase();
  const admin = adminClient();
  if (/^[a-z0-9]{5,6}$/.test(raw)) {
    const { data: biz } = await admin.from("businesses").select("public_key").eq("short_code", raw).maybeSingle();
    if (biz?.public_key) {
      const slug2 = await slugOf(admin, "public_key", biz.public_key);
      if (slug2) return go(`${reviewBase()}/${slug2}`);
      const appUrl = (Deno.env.get("REVIEW_PAGE_URL") || Deno.env.get("APP_URL") || "https://review.localocto.com").replace(/\/+$/, "");
      return new Response(null, { status: 302, headers: { Location: `${appUrl}/review?b=${encodeURIComponent(biz.public_key)}`, "Cache-Control": "no-store" } });
    }
  }
  let token = raw.split("-").pop() ?? "";
  const short = raw.match(/^([a-z0-9]{5,6})-([a-z0-9]{4})$/);
  if (short) {
    const { data: biz } = await admin.from("businesses").select("id").eq("short_code", short[1]).maybeSingle();
    const { data: c } = biz ? await admin.from("contacts").select("token").eq("business_id", biz.id).eq("code", short[2]).maybeSingle() : { data: null };
    token = c?.token ?? "";
  }
  if (!/^[a-f0-9]{8,64}$/.test(token)) return toReviewPage(token || raw);
  const { data: contact } = await admin.from("contacts").select("id, business_id, code, first_name, last_name, status, clicked_at, businesses(review_link)").eq("token", token).maybeSingle();
  if (!contact) {
    const { data: biz } = await admin.from("businesses").select("public_key").eq("public_key", token).maybeSingle();
    if (biz) {
      const slug2 = await slugOf(admin, "public_key", token);
      if (slug2) return go(`${reviewBase()}/${slug2}`);
      const appUrl = (Deno.env.get("REVIEW_PAGE_URL") || Deno.env.get("APP_URL") || "https://review.localocto.com").replace(/\/+$/, "");
      return new Response(null, { status: 302, headers: { Location: `${appUrl}/review?b=${encodeURIComponent(token)}`, "Cache-Control": "no-store" } });
    }
  }
  const business = contact?.businesses;
  if (!contact || !business?.review_link) return toReviewPage(token);
  const isBot = BOT.test(req.headers.get("user-agent") ?? "");
  if (!isBot && !contact.clicked_at) {
    await admin.from("contacts").update({
      clicked_at: (/* @__PURE__ */ new Date()).toISOString(),
      next_send_at: null,
      status: contact.status === "reviewed" ? "reviewed" : "clicked"
    }).eq("id", contact.id);
    await admin.from("notifications").insert({
      business_id: contact.business_id,
      type: "link_clicked",
      title: "Review link clicked",
      body: `${`${contact.first_name} ${contact.last_name}`.trim()} opened your review link.`
    });
  }
  const slug = contact.code ? await slugOf(admin, "id", contact.business_id) : "";
  if (slug) return go(`${reviewBase()}/${slug}/${contact.code}`);
  return toReviewPage(token);
});
