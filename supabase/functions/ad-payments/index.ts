import { createClient } from "npm:@supabase/supabase-js@2";
import md5 from "npm:crypto-js@4.2.0/md5";

const ADMIN_EMAILS = new Set(["aleeshopping2026@gmail.com", "aleeshopping@gmail.com"]);
const PAYHERE_LIVE = "https://www.payhere.lk/pay/checkout";
const PAYHERE_SANDBOX = "https://sandbox.payhere.lk/pay/checkout";
const AD_TYPES = new Set(["country", "popup", "banner", "verified"]);
const DURATION_UNITS = new Set(["day", "month", "year"]);

type Json = Record<string, unknown>;

function json(status: number, body: Json, siteOrigin: string) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Access-Control-Allow-Origin": siteOrigin,
      "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      Vary: "Origin",
    },
  });
}

function env(name: string) {
  return Deno.env.get(name)?.trim() || "";
}

function siteUrl() {
  const raw = env("ALEE_SITE_URL");
  if (!raw) throw new Error("Set ALEE_SITE_URL in Supabase Function Secrets.");
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("ALEE_SITE_URL must use HTTPS.");
  return url;
}

function supabaseAdmin() {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY") || (() => {
    try { return JSON.parse(env("SUPABASE_SECRET_KEYS")).default || ""; } catch { return ""; }
  })();
  if (!url || !key) throw new Error("Supabase server-side credentials are unavailable.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function supabaseUser(token: string) {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_ANON_KEY") || env("SUPABASE_PUBLISHABLE_KEY") || (() => {
    try { return JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS")).default || ""; } catch { return ""; }
  })();
  if (!url || !key) throw new Error("Supabase user authentication is not configured.");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

function md5Upper(value: string) {
  return md5(value).toString().toUpperCase();
}

function cleanText(value: unknown, max: number, label: string, required = false) {
  if (typeof value !== "string") throw new Error(`${label} is required.`);
  const result = value.trim();
  if ((required && !result) || result.length > max) throw new Error(`Check the ${label} field.`);
  return result;
}

function safeMediaUrl(value: unknown, userId: string) {
  if (typeof value !== "string") throw new Error("Upload the promotion image first.");
  const url = new URL(value);
  const project = new URL(env("SUPABASE_URL"));
  const marker = "/storage/v1/object/public/platform-posts/";
  const path = url.pathname.split(marker)[1] || "";
  if (url.origin !== project.origin || !path.startsWith(`${userId}/ad-payment-requests/`)) {
    throw new Error("The uploaded image must belong to your ALEE account.");
  }
  return url.href;
}

function safeLink(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw new Error("Add the link customers should open.");
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error("Use a secure https:// destination link.");
  return url.href;
}

async function customerForCheckout(value: unknown) {
  if (!value || typeof value !== "object") throw new Error("Enter the billing details required by PayHere.");
  const customer = value as Json;
  const fullName = cleanText(customer.full_name, 100, "full name", true);
  const parts = fullName.split(/\s+/);
  const firstName = parts.shift() || "Customer";
  const lastName = parts.join(" ") || firstName;
  const phone = cleanText(customer.phone, 30, "phone number", true);
  const address = cleanText(customer.address, 200, "billing address", true);
  const city = cleanText(customer.city, 80, "city", true);
  const country = cleanText(customer.country, 80, "country", true);
  if (!/^[+0-9()\s.-]{7,30}$/.test(phone)) throw new Error("Enter a valid phone number.");
  return { fullName, firstName, lastName, phone, address, city, country };
}

async function createCheckout(admin: ReturnType<typeof supabaseAdmin>, user: { id: string; email?: string }, body: Json, site: URL) {
  if (!user.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email)) {
    throw new Error("An email address is required for PayHere checkout. Sign in with an email account.");
  }
  const adType = String(body.ad_type || "");
  if (!AD_TYPES.has(adType)) throw new Error("Choose a priced promotion type. Offer pricing still needs host confirmation.");
  const unit = String(body.duration_unit || "");
  if (!DURATION_UNITS.has(unit) || (adType === "verified" && unit === "day")) throw new Error("Choose a valid promotion duration.");
  const quantity = Number(body.duration_quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 36) throw new Error("Duration must be between 1 and 36.");
  if (adType === "verified" && !body.shop_id) throw new Error("A verified badge can only be requested for your own shop.");

  const title = cleanText(body.title, 120, "promotion name", true);
  const description = cleanText(body.description, 1000, "description", true);
  const link = safeLink(body.link_url);
  const mediaUrl = safeMediaUrl(body.media_url, user.id);
  const country = adType === "country" ? String(body.country_code || "LK").toUpperCase() : "LK";
  if (!/^[A-Z]{2}$/.test(country)) throw new Error("Choose a valid target country.");

  let shopName = "";
  if (body.shop_id) {
    const { data: shop, error } = await admin.from("seller_shops")
      .select("id,shop_name").eq("id", String(body.shop_id)).eq("owner_id", user.id).maybeSingle();
    if (error) throw new Error("Could not verify your shop. Reload and try again.");
    if (!shop) throw new Error("Choose a shop owned by your ALEE account.");
    shopName = String(shop.shop_name || "");
  }

  const { data: priceRow, error: priceError } = await admin.from("banner_ad_pricing")
    .select("base_price_usd").eq("ad_type", adType).maybeSingle();
  if (priceError || !priceRow) throw new Error("Banner pricing is not configured. Run banner-pricing-schema.sql first.");
  const baseRate = Number(priceRow.base_price_usd);
  if (!Number.isFinite(baseRate) || baseRate <= 0) throw new Error("The selected promotion currently has no payable price.");
  const baseUnits = adType === "verified" ? (unit === "year" ? 12 : 1) * quantity
    : (unit === "day" ? 1 : unit === "month" ? 30 : 365) * quantity;
  const discount = unit === "month" ? 0.1 : unit === "year" ? 0.2 : 0;
  const amount = Number((baseRate * baseUnits * (1 - discount)).toFixed(2));
  const customer = await customerForCheckout(body.customer);
  const merchantId = env("PAYHERE_MERCHANT_ID");
  const merchantSecret = env("PAYHERE_MERCHANT_SECRET");
  if (!merchantId || !merchantSecret) throw new Error("PayHere is not configured yet. Add its merchant credentials to Supabase Edge Function Secrets.");
  const orderId = crypto.randomUUID();
  const itemName = `ALEE ${adType} ${title}`.slice(0, 100);

  const { error: insertError } = await admin.from("ad_payment_orders").insert({
    id: orderId,
    user_id: user.id,
    shop_id: body.shop_id ? String(body.shop_id) : null,
    shop_name: shopName,
    ad_type: adType,
    title,
    description,
    link_url: link,
    media_url: mediaUrl,
    country_code: country,
    duration_unit: unit,
    duration_quantity: quantity,
    amount_usd: amount,
    status: "pending",
    advertiser_name: customer.fullName,
    advertiser_email: user.email || "",
    advertiser_phone: customer.phone,
  });
  if (insertError) throw new Error("Could not save the payment request. Run ad-payments-schema.sql and retry.");

  const currency = "USD";
  const amountText = amount.toFixed(2);
  const hash = md5Upper(`${merchantId}${orderId}${amountText}${currency}${md5Upper(merchantSecret)}`);
  const returnUrl = new URL("banner-ads.html", site);
  returnUrl.searchParams.set("order", orderId);
  returnUrl.searchParams.set("payment", "returned");
  const cancelUrl = new URL(returnUrl);
  cancelUrl.searchParams.set("payment", "cancelled");
  const notifyUrl = `${env("SUPABASE_URL").replace(/\/$/, "")}/functions/v1/payhere-notify`;

  return {
    order_id: orderId,
    checkout_url: env("PAYHERE_MODE").toLowerCase() === "live" ? PAYHERE_LIVE : PAYHERE_SANDBOX,
    fields: {
      merchant_id: merchantId,
      return_url: returnUrl.href,
      cancel_url: cancelUrl.href,
      notify_url: notifyUrl,
      first_name: customer.firstName,
      last_name: customer.lastName,
      email: user.email || "",
      phone: customer.phone,
      address: customer.address,
      city: customer.city,
      country: customer.country,
      order_id: orderId,
      items: itemName,
      currency,
      amount: amountText,
      hash,
    },
  };
}

Deno.serve(async (request) => {
  let site: URL;
  try { site = siteUrl(); } catch (error) { return new Response(String(error), { status: 500 }); }
  const origin = request.headers.get("origin");
  if (origin && origin !== site.origin) return json(403, { error: "This site is not allowed." }, site.origin);
  if (request.method === "OPTIONS") return new Response("ok", { headers: {
    "Access-Control-Allow-Origin": site.origin,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS", Vary: "Origin",
  } });
  if (request.method !== "POST") return json(405, { error: "Method not allowed." }, site.origin);

  try {
    const authorization = request.headers.get("authorization") || "";
    const token = authorization.replace(/^Bearer\s+/i, "");
    if (!token) return json(401, { error: "Sign in to continue." }, site.origin);
    const userClient = supabaseUser(token);
    const { data: auth, error: authError } = await userClient.auth.getUser(token);
    if (authError || !auth.user?.id) return json(401, { error: "Your sign-in expired. Sign in and try again." }, site.origin);
    const body = await request.json() as Json;
    const admin = supabaseAdmin();

    if (body.action === "create_checkout") {
      const checkout = await createCheckout(admin, { id: auth.user.id, email: auth.user.email || "" }, body, site);
      return json(200, checkout, site.origin);
    }

    const email = String(auth.user.email || "").trim().toLowerCase();
    if (!ADMIN_EMAILS.has(email)) return json(403, { error: "Host access only." }, site.origin);
    if (body.action === "reject") {
      const orderId = String(body.order_id || "");
      if (!/^[0-9a-f-]{36}$/i.test(orderId)) return json(400, { error: "Invalid request ID." }, site.origin);
      const reviewNote = cleanText(body.review_note ?? "", 500, "review note");
      const { data, error } = await admin.from("ad_payment_orders")
        .update({ status: "rejected", review_note: reviewNote, updated_at: new Date().toISOString() })
        .eq("id", orderId).eq("status", "paid_review")
        .select("id,status").maybeSingle();
      if (error) return json(400, { error: error.message || "Could not reject this request." }, site.origin);
      if (!data) return json(409, { error: "This request is no longer waiting for review." }, site.origin);
      return json(200, { ok: true, result: data }, site.origin);
    }
    if (body.action === "approve") {
      const orderId = String(body.order_id || "");
      if (!/^[0-9a-f-]{36}$/i.test(orderId)) return json(400, { error: "Invalid request ID." }, site.origin);
      const { data, error } = await admin.rpc("publish_paid_ad_request", { p_order_id: orderId, p_actor: auth.user.id });
      if (error) return json(400, { error: error.message || "Could not publish this request." }, site.origin);
      return json(200, { ok: true, result: Array.isArray(data) ? data[0] : data }, site.origin);
    }
    return json(400, { error: "Unknown action." }, site.origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Payment request failed.";
    return json(400, { error: message }, site.origin);
  }
});
