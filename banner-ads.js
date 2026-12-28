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
  const rates = { country: 6, popup: 4, banner: 12 };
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
    $("pricingTerms").textContent = `Pay securely with PayHere. Monthly bookings get 10% off; yearly bookings get 20% off. Verified badge starts at $${verifiedMonthlyRate}/month. All paid requests are reviewed before publication.`;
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
    if (kind === "offer") {
      $("priceAmount").textContent = "Confirm";
      $("priceDescription").textContent = "Offer pricing is confirmed by the host.";
      $("priceDiscount").textContent = "Host to confirm";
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
    $("countryWrap").hidden = kind !== "country";
    $("verifiedNote").hidden = kind !== "verified";
    $("billingFields").hidden = kind === "offer";
    $("billingFields").disabled = kind === "offer";
    $("mediaSizeHint").textContent = `Recommended image size: ${sizes[kind]}. The image is uploaded securely to ALEE before checkout.`;
    $("mediaLabelText").textContent = kind === "verified" ? "Shop logo" : "Promotion image";
    if (kind === "verified" && form.elements.period.value === "day") form.elements.period.value = "month";
    form.elements.period.querySelector('option[value="day"]').disabled = kind === "verified";
    submitButton.innerHTML = kind === "offer"
      ? '<i class="fa-brands fa-whatsapp"></i> Ask for offer pricing'
      : '<i class="fa-solid fa-lock"></i> Continue to secure payment';
    $("priceDescription").textContent = kind === "verified"
      ? `Verified badge is $${verifiedMonthlyRate} per month.`
      : kind === "offer" ? "Offer pricing is confirmed by the host." : `Starting price: $${rates[kind]} per day.`;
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
      full_name: form.elements.billingName.value.trim(),
      phone: form.elements.billingPhone.value.trim(),
      address: form.elements.billingAddress.value.trim(),
      city: form.elements.billingCity.value.trim(),
      country: form.elements.billingCountry.value.trim(),
    };
  }

  function submitPayHere(checkout) {
    if (!checkout?.checkout_url || !checkout?.fields) throw new Error("PayHere did not return a checkout form.");
    const paymentForm = document.createElement("form");
    paymentForm.method = "POST";
    paymentForm.action = checkout.checkout_url;
    paymentForm.style.display = "none";
    for (const [name, value] of Object.entries(checkout.fields)) {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = String(value ?? "");
      paymentForm.append(input);
    }
    document.body.append(paymentForm);
    paymentForm.submit();
  }

  async function sendOfferRequest(mediaUrl) {
    const phone = "94761389936";
    const period = form.elements.period.value;
    const quantity = Number(form.elements.quantity.value) || 1;
    const shopUrl = shop?.id ? new URL(`/shop/?shop=${encodeURIComponent(shop.id)}`, location.href).href : "No shop profile";
    const message = `aleeshopping Offer request\n\nAdvertiser: ${shop?.shop_name || profile?.full_name || user.email}\nShop link: ${shopUrl}\nContact: ${shop?.phone || profile?.mobile || "Please ask me"}\nName: ${form.elements.title.value.trim()}\nDescription: ${form.elements.description.value.trim()}\nCustomer link: ${form.elements.link.value.trim()}\nDuration: ${quantity} ${period}${quantity === 1 ? "" : "s"}\nImage: ${mediaUrl}\n\nPlease confirm the offer price and review this request.`;
    location.href = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
  }

  async function sendRequest() {
    if (!form.reportValidity() || !user) return;
    if (kind === "verified" && !shop) throw new Error("A verified badge requires a shop on your account.");
    submitButton.disabled = true;
    status.textContent = kind === "offer" ? "Uploading the offer image…" : "Uploading the image and preparing secure checkout…";
    try {
      const mediaUrl = await uploadImage(form.elements.media.files[0]);
      if (kind === "offer") {
        await sendOfferRequest(mediaUrl);
        return;
      }
      const body = {
        action: "create_checkout",
        ad_type: kind,
        shop_id: shop?.id || null,
        title: form.elements.title.value.trim(),
        description: form.elements.description.value.trim(),
        link_url: form.elements.link.value.trim(),
        media_url: mediaUrl,
        country_code: kind === "country" ? form.elements.country.value : (shop?.country_code || "LK"),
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
        throw new Error(message || error.message || "Could not start PayHere checkout.");
      }
      status.textContent = "Opening PayHere secure checkout…";
      submitPayHere(data);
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
        status.textContent = "PayHere did not complete the payment. You can try again with a new request.";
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
    status.textContent = "PayHere is still processing the confirmation. Refresh this page shortly to check again.";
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
      client.from("alee_profiles").select("full_name,mobile").eq("user_id", user.id).maybeSingle(),
    ]);
    shop = shopData || null;
    profile = profileData || null;
    form.elements.billingName.value = profile?.full_name || shop?.shop_name || "";
    form.elements.billingPhone.value = profile?.mobile || shop?.phone || "";
    form.elements.billingAddress.value = shop?.address || "";
    await loadPricing();
    fillCountries();
    layout.hidden = false;
    const requestedKind = new URLSearchParams(location.search).get("kind");
    if (["country", "popup", "banner", "offer", "verified"].includes(requestedKind)) selectKind(requestedKind);
    else selectKind("country");
    await showReturnedPayment(new URLSearchParams(location.search).get("order"));
  }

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
