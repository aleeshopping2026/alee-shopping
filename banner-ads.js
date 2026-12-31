(() => {
  const $ = (id) => document.getElementById(id);
  const form = $("requestForm");
  const gate = $("gate");
  const layout = $("requestLayout");
  const status = $("formStatus");
  const submitButton = $("sendRequest");
  let client = window.aleeSupabase;
  let user = null;
  let shop = null;
  let profile = null;
  let kind = "country";

  const labels = { country: "Country Ad", popup: "Popup Ad", banner: "Homepage Banner", offer: "Offer", verified: "Verified badge" };
  const rates = { country: 6, popup: 4, banner: 12, offer: 0 };
  let verifiedMonthlyRate = 10;
  const sizes = {
    country: "1200 × 600 px (2:1)",
    popup: "1200 × 350 px (wide strip)",
    banner: "1600 × 500 px (homepage banner)",
    offer: "1200 × 600 px (2:1)",
    verified: "512 × 512 px shop logo",
  };
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);

  function showGate(message, link = false) {
    gate.hidden = false;
    gate.textContent = message;
    if (link) {
      const anchor = document.createElement("a");
      anchor.href = "/";
      anchor.textContent = " Return to aleeshopping";
      gate.append(anchor);
    }
  }

  async function loadPricing() {
    const { data, error } = await client.from("banner_ad_pricing").select("ad_type,base_price_usd");
    if (error) throw new Error("Could not load current promotion prices. Check banner-pricing-schema.sql.");
    for (const row of data || []) {
      const value = Number(row.base_price_usd);
      if (!Number.isFinite(value) || value < 0) continue;
      if (row.ad_type === "verified") verifiedMonthlyRate = value;
      else if (Object.hasOwn(rates, row.ad_type)) rates[row.ad_type] = value;
    }
    $("pricingTerms").textContent = `Pay securely with Payable. Monthly bookings get 10% off; yearly bookings get 20% off. Verified badge starts at $${verifiedMonthlyRate}/month. Paid promotions are published after payment confirmation.`;
  }

  function fillCountries() {
    const select = $("countrySelect");
    select.innerHTML = (window.aleeCountries || []).map((country) =>
      `<option value="${escapeHtml(country.code)}">${escapeHtml(country.flag || "🌐")} ${escapeHtml(country.name)}</option>`
    ).join("");
    select.value = shop?.country_code || "LK";
  }

  function updatePrice() {
    const period = form.elements.period.value;
    const quantity = Math.max(1, Number(form.elements.quantity.value) || 1);
    $("priceType").textContent = labels[kind];
    $("priceDuration").textContent = `${quantity} ${period}${quantity === 1 ? "" : "s"}`;
    submitButton.disabled = kind === "offer" && rates.offer <= 0;
    if (kind === "offer" && rates.offer <= 0) {
      $("priceAmount").textContent = "Unavailable";
      $("priceDescription").textContent = "Offer pricing has not been set yet.";
      $("priceDiscount").textContent = "—";
      return;
    }
    const units = kind === "verified"
      ? quantity * (period === "year" ? 12 : 1)
      : quantity * (period === "day" ? 1 : period === "month" ? 30 : 365);
    const subtotal = (kind === "verified" ? verifiedMonthlyRate : rates[kind]) * units;
    const discount = period === "month" ? 0.1 : period === "year" ? 0.2 : 0;
    const total = subtotal * (1 - discount);
    $("priceAmount").textContent = `USD $${total.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    $("priceDescription").textContent = kind === "verified"
      ? `Verified badge is $${verifiedMonthlyRate} per month.`
      : `Starting price: $${rates[kind]} per day.`;
    $("priceDiscount").textContent = discount ? `${Math.round(discount * 100)}% · −$${(subtotal - total).toFixed(2)}` : "—";
  }

  function selectKind(nextKind) {
    if (nextKind === "verified" && !shop) {
      status.textContent = "Open a shop on your ALEE account before requesting its verified badge.";
      return;
    }
    kind = nextKind;
    document.querySelectorAll(".type").forEach((button) => button.classList.toggle("active", button.dataset.kind === kind));
    $("countryWrap").hidden = kind !== "country" && kind !== "offer";
    $("verifiedNote").hidden = kind !== "verified";
    $("mediaSizeHint").textContent = `Recommended image size: ${sizes[kind]}. The image is uploaded securely to ALEE before checkout.`;
    $("mediaLabelText").textContent = kind === "verified" ? "Shop logo" : "Promotion image";
    if (kind === "verified" && form.elements.period.value === "day") form.elements.period.value = "month";
    form.elements.period.querySelector('option[value="day"]').disabled = kind === "verified";
    submitButton.innerHTML = '<i class="fa-solid fa-lock"></i> Continue to secure payment';
    $("priceDescription").textContent = kind === "verified"
      ? `Verified badge is $${verifiedMonthlyRate} per month.`
      : `Starting price: $${rates[kind]} per day.`;
    updatePrice();
  }

  async function uploadImage(file) {
    if (!file || !file.type.startsWith("image/")) throw new Error("Choose a JPG, PNG, WebP or GIF image.");
    if (file.size > 10 * 1024 * 1024) throw new Error("Please choose an image smaller than 10 MB.");
    const extension = (file.name.match(/\.([a-z0-9]+)$/i) || [])[1] || "jpg";
    const path = `${user.id}/ad-payment-requests/${crypto.randomUUID()}.${extension}`;
    const uploaded = await client.storage.from("platform-posts").upload(path, file, {
      contentType: file.type,
      upsert: false,
    });
    if (uploaded.error) throw new Error(`Could not upload the image: ${uploaded.error.message}`);
    return client.storage.from("platform-posts").getPublicUrl(path).data.publicUrl;
  }

  function customerDetails() {
    return {
      full_name: String(profile?.full_name || "").trim(),
      phone: String(profile?.mobile || "").trim(),
      address: String(profile?.address || "").trim(),
      city: String(profile?.city || "").trim(),
      country: (window.aleeCountries || []).find((item) => item.code === profile?.country_code)?.name || "",
    };
  }

  function openCheckout(checkout) {
    if (!checkout?.checkout_url) throw new Error("Payable did not return a checkout URL.");
    const url = new URL(checkout.checkout_url);
    if (url.protocol !== "https:" || url.hostname !== "payments.lk") throw new Error("Unexpected checkout address.");
    location.assign(url.href);
  }

  async function sendRequest() {
    if (!form.reportValidity() || !user) return;
    if (kind === "verified" && !shop) throw new Error("A verified badge requires a shop on your account.");
    if (Object.values(customerDetails()).some((value) => !value)) {
      status.textContent = "Please complete your name, mobile, address, city and country in My Profile before checkout. ";
      const link = document.createElement("a");
      link.href = "/?aleeOpenAccount=1";
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "Open account";
      status.append(link, " and choose My Profile, then return here.");
      return;
    }
    submitButton.disabled = true;
    status.textContent = "Uploading the image and preparing secure checkout…";
    try {
      const mediaUrl = await uploadImage(form.elements.media.files[0]);
      const body = {
        action: "create_checkout",
        ad_type: kind,
        shop_id: shop?.id || null,
        title: form.elements.title.value.trim(),
        description: form.elements.description.value.trim(),
        link_url: form.elements.link.value.trim(),
        media_url: mediaUrl,
        country_code: (kind === "country" || kind === "offer") ? form.elements.country.value : (shop?.country_code || "LK"),
        duration_unit: form.elements.period.value,
        duration_quantity: Number(form.elements.quantity.value),
        customer: customerDetails(),
      };
      const { data, error } = await client.functions.invoke("ad-payments", { body });
      if (error) {
        let message = "";
        if (typeof error.context?.json === "function") {
          try {
            const response = await error.context.json();
            message = response?.error || response?.message || "";
          } catch (_) {}
        }
        if (!message && error.name === "FunctionsFetchError") {
          message = "Could not reach the payment service. Check your connection and try again.";
        }
        throw new Error(message || error.message || "Could not start Payable checkout.");
      }
      status.textContent = "Opening Payable checkout…";
      openCheckout(data);
    } catch (error) {
      console.error("Promotion checkout could not start", error);
      status.textContent = error?.message || "Could not prepare this payment request.";
      submitButton.disabled = false;
    }
  }

  async function showReturnedPayment(orderId) {
    if (!orderId) return;
    status.textContent = "Checking payment status…";
    for (let attempt = 0; attempt < 6; attempt++) {
      const { data: confirmation, error: confirmationError } = await client.functions.invoke("ad-payments", { body: { action: "confirm_checkout", order_id: orderId } });
      if (confirmationError) {
        status.textContent = "Payment status could not be checked. Refresh this page shortly.";
        return;
      }
      if (confirmation?.status === "test_succeeded") {
        status.textContent = "Sandbox payment confirmed. No promotion was published.";
        return;
      }
      const { data, error } = await client.from("ad_payment_orders")
        .select("status,ad_type,amount_usd").eq("id", orderId).eq("user_id", user.id).maybeSingle();
      if (error) {
        status.textContent = "The payment status could not be loaded. Refresh this page in a moment.";
        return;
      }
      if (data?.status === "paid_review") {
        status.textContent = "Payment received. Your request is waiting for ALEE review before it appears on the site.";
        return;
      }
      if (data?.status === "approved") {
        status.textContent = "Payment confirmed and your promotion is now published.";
        return;
      }
      if (data?.status === "payment_failed") {
        status.textContent = "The payment was not completed. You can try again with a new request.";
        return;
      }
      if (data?.status === "rejected") {
        status.textContent = "Your paid request was not approved. Contact ALEE support about the next steps.";
        return;
      }
      if (new URLSearchParams(location.search).get("payment") === "cancelled") {
        status.textContent = "Checkout was cancelled. No promotion was published.";
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    status.textContent = "Payable is still processing the confirmation. Refresh this page shortly to check again.";
  }

  async function init() {
    for (let attempt = 0; !client && attempt < 25; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      client = window.aleeSupabase;
    }
    if (!client) return showGate("Supabase is not configured. Check backend-config.js and reload.");
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
    user = sessionData?.session?.user || null;
    $("signedIn").textContent = user?.email || "Sign in required";
    if (!user) return showGate("Sign in to your ALEE profile to request a promotion.", true);

    const [{ data: shopData }, { data: profileData }] = await Promise.all([
      client.from("seller_shops").select("id,shop_name,phone,address,country_code").eq("owner_id", user.id).maybeSingle(),
      client.from("alee_profiles").select("full_name,mobile,address,city,country_code").eq("user_id", user.id).maybeSingle(),
    ]);
    shop = shopData || null;
    profile = profileData || null;
    await loadPricing();
    fillCountries();
    layout.hidden = false;
    const requestedKind = new URLSearchParams(location.search).get("kind");
    if (["country", "popup", "banner", "offer", "verified"].includes(requestedKind)) selectKind(requestedKind);
    else selectKind("country");
    await showReturnedPayment(new URLSearchParams(location.search).get("order"));
  }

  window.addEventListener("focus", async () => {
    if (!client || !user) return;
    const { data, error } = await client.from("alee_profiles")
      .select("full_name,mobile,address,city,country_code").eq("user_id", user.id).maybeSingle();
    if (error) return;
    profile = data || null;
    if (kind !== "offer" && Object.values(customerDetails()).every(Boolean)) status.textContent = "";
  });

  form.addEventListener("change", (event) => {
    if (event.target.name === "period" || event.target.name === "quantity") updatePrice();
  });
  form.elements.quantity.addEventListener("input", updatePrice);
  document.querySelectorAll(".type").forEach((button) => button.addEventListener("click", () => selectKind(button.dataset.kind)));
  submitButton.addEventListener("click", () => sendRequest().catch((error) => {
    status.textContent = error?.message || "Could not submit this request.";
    submitButton.disabled = false;
  }));
  init().catch((error) => {
    console.error("Banner ad page could not start", error);
    showGate(error?.message || "Could not load your ALEE account.");
  });
})();
