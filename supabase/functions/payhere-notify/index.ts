import { createClient } from "npm:@supabase/supabase-js@2";
import md5 from "npm:crypto-js@4.2.0/md5";

const md5Upper = (value: string) => md5(value).toString().toUpperCase();
const equalConstantTime = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL") || "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => {
    try { return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || ""; } catch { return ""; }
  })();
  if (!url || !key) throw new Error("Supabase service credentials are not configured.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  try {
    const form = new URLSearchParams(await request.text());
    const merchantId = Deno.env.get("PAYHERE_MERCHANT_ID") || "";
    const merchantSecret = Deno.env.get("PAYHERE_MERCHANT_SECRET") || "";
    const receivedMerchant = form.get("merchant_id") || "";
    const orderId = form.get("order_id") || "";
    const paymentId = form.get("payment_id") || "";
    const amountText = form.get("payhere_amount") || "";
    const currency = form.get("payhere_currency") || "";
    const statusCode = form.get("status_code") || "";
    const receivedSignature = (form.get("md5sig") || "").toUpperCase();
    if (!merchantId || !merchantSecret || receivedMerchant !== merchantId || !orderId || !receivedSignature) {
      return new Response("Invalid notification", { status: 400 });
    }
    const expectedSignature = md5Upper(
      `${merchantId}${orderId}${amountText}${currency}${statusCode}${md5Upper(merchantSecret)}`,
    );
    if (!equalConstantTime(expectedSignature, receivedSignature)) return new Response("Invalid signature", { status: 400 });

    const admin = serviceClient();
    const { data: order, error: fetchError } = await admin.from("ad_payment_orders")
      .select("id,status,amount_usd,currency,payhere_payment_id")
      .eq("id", orderId).maybeSingle();
    if (fetchError || !order) return new Response("Order not found", { status: 404 });
    const receivedAmount = Number(amountText);
    if (!Number.isFinite(receivedAmount) || receivedAmount.toFixed(2) !== Number(order.amount_usd).toFixed(2)
      || currency !== order.currency) return new Response("Payment amount mismatch", { status: 400 });

    if (["paid_review", "approved"].includes(order.status)) return new Response("OK", { status: 200 });
    if (order.status !== "pending") return new Response("Order is not awaiting payment", { status: 409 });
    if (statusCode === "2") {
      const { error } = await admin.from("ad_payment_orders").update({
        status: "paid_review",
        paid_at: new Date().toISOString(),
        payhere_payment_id: paymentId || null,
        gateway_status_code: statusCode,
      }).eq("id", orderId).eq("status", "pending");
      if (error) throw error;
    } else if (["-1", "-2", "-3"].includes(statusCode)) {
      const { error } = await admin.from("ad_payment_orders").update({
        status: "payment_failed",
        payhere_payment_id: paymentId || null,
        gateway_status_code: statusCode,
      }).eq("id", orderId).eq("status", "pending");
      if (error) throw error;
    }
    return new Response("OK", { status: 200 });
  } catch (error) {
    console.error("PayHere notification could not be processed", error);
    return new Response("Notification processing failed", { status: 500 });
  }
});
