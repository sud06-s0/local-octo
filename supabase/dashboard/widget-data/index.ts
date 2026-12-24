// supabase/dashboard/widget-data/index.ts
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

// supabase/functions/_shared/widgetCheck.ts
function publicPageUrl(raw) {
  let s = String(raw ?? "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (!/^https?:$/.test(u.protocol)) return "";
    const h = u.hostname.toLowerCase();
    if (!h.includes(".") || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return "";
    if (/^(\d+\.){3}\d+$/.test(h) && /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return "";
    if (h.startsWith("[")) return "";
    u.hash = "";
    return u.href.slice(0, 500);
  } catch {
    return "";
  }
}

// supabase/functions/widget-data/index.ts
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "GET") return json({ error: "Use GET" }, 405);
  const q = new URL(req.url).searchParams;
  const key = q.get("k") ?? "";
  const w = ["reviews", "gallery", "blog"].find((x) => x === q.get("w")) ?? "faq";
  if (!/^[a-f0-9]{24}$/.test(key)) return json({ error: "Widget not found" }, 404);
  const admin = adminClient();
  const { data: b } = await admin.from("businesses").select("id, name, review_link, google_rating, google_review_count, widget_settings, widget_seen").eq("public_key", key).maybeSingle();
  if (!b) return json({ error: "Widget not found" }, 404);
  const seen = b.widget_seen ?? {};
  if (!seen[w] || Date.now() - new Date(seen[w]).getTime() > 36e5)
    await admin.from("businesses").update({ widget_seen: { ...seen, [w]: (/* @__PURE__ */ new Date()).toISOString() } }).eq("id", b.id);
  const page = publicPageUrl(q.get("u"));
  if (page) {
    const { data: wc } = await admin.from("widget_connections").select("loaded_at, loaded_url").eq("business_id", b.id).eq("widget", w).maybeSingle();
    if (!wc?.loaded_at || wc.loaded_url !== page || Date.now() - new Date(wc.loaded_at).getTime() > 6e5) {
      const now = (/* @__PURE__ */ new Date()).toISOString();
      await admin.from("widget_connections").upsert({ business_id: b.id, widget: w, loaded_at: now, loaded_url: page, updated_at: now }, { onConflict: "business_id,widget" });
    }
  }
  const settings = (b.widget_settings ?? {})[w] ?? {};
  const business = { name: b.name, reviewUrl: b.review_link || "", rating: b.google_rating != null ? Number(b.google_rating) : null, reviewCount: b.google_review_count ?? null };
  const cache = { "Cache-Control": "public, max-age=300" };
  if (w === "faq") {
    const { data: data2 } = await admin.from("faqs").select("question, answer").eq("business_id", b.id).order("position").order("created_at").limit(50);
    return json({ business, settings, items: data2 ?? [] }, 200, cache);
  }
  if (w === "blog") {
    const slug = (q.get("p") ?? "").toLowerCase();
    if (slug) {
      if (!/^[a-z0-9-]{1,90}$/.test(slug)) return json({ error: "Article not found" }, 404);
      const { data: data3 } = await admin.from("blog_posts").select("slug, title, meta_description, body, image_url, published_at").eq("business_id", b.id).eq("slug", slug).maybeSingle();
      if (!data3) return json({ business, settings, error: "Article not found" }, 404);
      return json({ business, settings, post: data3 }, 200, cache);
    }
    const count2 = Math.min(60, Math.max(3, Number(settings.count) || 12));
    const { data: data2 } = await admin.from("blog_posts").select("slug, title, excerpt, image_url, published_at").eq("business_id", b.id).lte("published_at", (/* @__PURE__ */ new Date()).toISOString()).order("published_at", { ascending: false }).limit(count2);
    return json({ business, settings, items: data2 ?? [] }, 200, cache);
  }
  if (w === "gallery") {
    const count2 = Math.min(48, Math.max(1, Number(settings.count) || 12));
    const { data: data2 } = await admin.from("business_photos").select("url, width, height").eq("business_id", b.id).order("created_at", { ascending: false }).limit(count2);
    return json({ business, settings, items: data2 ?? [] }, 200, cache);
  }
  const minRating = [3, 4, 5].includes(Number(settings.minRating)) ? Number(settings.minRating) : 4;
  const count = Math.min(24, Math.max(3, Number(settings.count) || 6));
  const { data } = await admin.from("reviews").select("author, author_photo_url, avatar_color, rating, text, review_created_at").eq("business_id", b.id).gte("rating", minRating).neq("text", "").order("review_created_at", { ascending: false }).limit(count);
  return json({ business, settings, items: data ?? [] }, 200, cache);
});
