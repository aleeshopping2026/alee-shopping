(function () {
  "use strict";
  const posClient = window.aleeSupabase;
  const posOriginalRefresh = window.refreshAll;
  const posOriginalAdd = window.addToCartByCode;
  let posShop = null;
  let posUser = null;
  let posBusy = false;
  let posPendingWrite = Promise.resolve();
  let posTimer = null;

  function posToast(message, type) {
    if (typeof showToast === "function") showToast(message, type || "info");
  }

  function posLocalKey() {
    return "alee_pos_state_" + (posUser ? posUser.id : "guest") + "_" + (posShop ? posShop.id : "shop");
  }

  function posCurrentData() {
    return {
      customers: customers || [],
      expenses: expenses || [],
      heldBills: heldBills || [],
      settings: settings || DEFAULT_SETTINGS,
      shift: shift || { open: false, openingFloat: 0, openedAt: null },
      billDesign: billDesign || DEFAULT_BILL_DESIGN,
      apiConfig: { url: "", key: "", intervalMins: apiConfig.intervalMins || 1, autoSync: true, lastSync: new Date().toISOString() }
    };
  }

  function posSaveAll() {
    try {
      localStorage.setItem(posLocalKey(), JSON.stringify(posCurrentData()));
    } catch (_) {}
    if (!posClient || !posUser || !posShop) {
      if (document.getElementById("held-count")) document.getElementById("held-count").textContent = heldBills.length;
      return Promise.resolve();
    }
    const payload = posCurrentData();
    posPendingWrite = posPendingWrite.catch(function () {}).then(async function () {
      const result = await posClient.from("seller_shops")
        .update({ pos_data: payload })
        .eq("id", posShop.id)
        .eq("owner_id", posUser.id);
      if (result.error) throw result.error;
    });
    posPendingWrite.catch(function (error) {
      posToast("POS details could not sync. " + (error.message || ""), "error");
    });
    if (document.getElementById("held-count")) document.getElementById("held-count").textContent = heldBills.length;
    return posPendingWrite;
  }

  function posMapProduct(row) {
    const code = String(row.pos_sku || row.pos_barcode || row.id);
    const sellPrice = Number(row.offer_price) > 0 && Number(row.offer_price) < Number(row.price)
      ? Number(row.offer_price) : Number(row.price);
    return {
      id: Number(row.id),
      code: code,
      name: row.name || "Item",
      category: row.category_label || row.category || "General",
      supplier: row.pos_supplier || posShop.shop_name || "ALEE",
      cost: Number(row.wholesale_price) || 0,
      price: sellPrice,
      basePrice: Number(row.price) || sellPrice,
      stock: Number(row.stock) || 0,
      image_urls: Array.isArray(row.image_urls) ? row.image_urls : [],
      free_shipping: Boolean(row.free_shipping),
      delivery_days: row.delivery_days == null ? null : Number(row.delivery_days),
      dbCategory: row.category || "other"
    };
  }

  function posMapSale(row) {
    const isOld = !row.date;
    const rawItems = Array.isArray(row.items) ? row.items : [];
    return {
      id: String(row.id || "ALEE"),
      sale_uuid: String(row.sale_uuid || (isOld ? row.id : "")),
      date: row.date || row.created_at || new Date().toISOString(),
      channel: row.channel || "Shop POS",
      customerId: row.customerId || null,
      customer: row.customer || "Walk-in Customer",
      method: row.method || row.payment_method || "Cash",
      subtotal: Number(row.subtotal ?? row.total ?? 0),
      discount: Number(row.discount || 0),
      tax: Number(row.tax || 0),
      total: Number(row.total || 0),
      profit: Number(row.profit || 0),
      status: String(row.status || "Completed").toLowerCase() === "refunded" ? "Refunded" : "Completed",
      cashier: row.cashier || "ALEE POS",
      cashTendered: Number(row.cashTendered ?? row.received ?? 0),
      change: Number(row.change || 0),
      items: rawItems.map(function (item) {
        return {
          id: Number(item.productId || item.id || 0),
          code: String(item.code || item.sku || item.barcode || item.productId || item.id || ""),
          name: item.name || "Item",
          qty: Number(item.qty ?? item.quantity ?? 1),
          quantity: Number(item.quantity ?? item.qty ?? 1),
          price: Number(item.price || 0),
          cost: Number(item.cost || 0),
          itemDiscount: Number(item.itemDiscount || 0)
        };
      })
    };
  }

  async function posLoadRemote(render) {
    if (!posClient) throw new Error("ALEE database setup could not load.");
    if (posBusy) return;
    posBusy = true;
    try {
      const sessionResult = await posClient.auth.getSession();
      if (sessionResult.error) throw sessionResult.error;
      posUser = sessionResult.data.session && sessionResult.data.session.user;
      if (!posUser) {
        posShop = null;
        products = [];
        sales = [];
        customers = [];
        if (typeof setSyncStatus === "function") setSyncStatus("local");
        if (render) posOriginalRefresh();
        posToast("Sign in to aleeshopping to use your shop POS.", "error");
        return;
      }
      const shopResult = await posClient.from("seller_shops")
        .select("id,owner_id,shop_name,currency_code,pos_sales,pos_data")
        .eq("owner_id", posUser.id).maybeSingle();
      if (shopResult.error) throw shopResult.error;
      if (!shopResult.data) {
        posShop = null;
        products = [];
        sales = [];
        customers = [];
        posToast("Create or open your shop from My Account first.", "error");
        if (render) posOriginalRefresh();
        return;
      }
      posShop = shopResult.data;
      const stored = posShop.pos_data && typeof posShop.pos_data === "object" ? posShop.pos_data : {};
      let local = {};
      try { local = JSON.parse(localStorage.getItem(posLocalKey()) || "{}"); } catch (_) {}
      const saved = Object.keys(stored).length ? stored : local;
      customers = Array.isArray(saved.customers) ? saved.customers : [];
      expenses = Array.isArray(saved.expenses) ? saved.expenses : [];
      heldBills = Array.isArray(saved.heldBills) ? saved.heldBills : [];
      settings = Object.assign({}, DEFAULT_SETTINGS, saved.settings || {}, { storeName: posShop.shop_name || "ALEE SYSTEMS" });
      shift = saved.shift || { open: false, openingFloat: 0, openedAt: null };
      billDesign = Object.assign({}, DEFAULT_BILL_DESIGN, saved.billDesign || {}, { storeName: posShop.shop_name || "ALEE SYSTEMS" });
      apiConfig = Object.assign({}, apiConfig, saved.apiConfig || {}, { url: "Supabase", key: "", autoSync: true });
      staff = Array.isArray(saved.staff) && saved.staff.length ? saved.staff : DEFAULT_STAFF;
      activeCashier = staff[0];
      const productResult = await posClient.from("seller_products")
        .select("id,owner_id,shop_id,name,price,wholesale_price,offer_price,stock,category,category_label,description,features,sizes,image_urls,pos_sku,pos_barcode,pos_supplier,free_shipping,delivery_days,created_at")
        .eq("shop_id", posShop.id).eq("owner_id", posUser.id).order("created_at", { ascending: false });
      if (productResult.error) throw productResult.error;
      products = (productResult.data || []).map(posMapProduct);
      sales = (Array.isArray(posShop.pos_sales) ? posShop.pos_sales : []).map(posMapSale);
      if (typeof setSyncStatus === "function") setSyncStatus("live");
      const last = document.getElementById("last-sync-label");
      if (last) last.textContent = "Last synced: " + new Date().toLocaleString();
      if (render) posOriginalRefresh();
    } finally {
      posBusy = false;
    }
  }

  window.saveAll = posSaveAll;
  window.refreshAll = function () {
    return posPendingWrite.catch(function () {}).then(function () {
      return posLoadRemote(true);
    }).catch(function (error) {
      if (typeof setSyncStatus === "function") setSyncStatus("local");
      posToast("Shop sync failed. " + (error.message || "Run the ALEE POS SQL file in Supabase."), "error");
    });
  };
  window.setupAutoSyncTimer = function () {
    if (posTimer) clearInterval(posTimer);
    posTimer = setInterval(function () {
      if (!document.hidden && posUser && !posBusy) posLoadRemote(true).catch(function () {});
    }, 30000);
  };
  window.syncProductsFromWebsite = async function () {
    try {
      await posLoadRemote(true);
      posToast("Shop products and sales synced.");
    } catch (error) {
      posToast(error.message || "Could not sync the shop.", "error");
    }
  };
  window.simulateWebsiteSync = window.syncProductsFromWebsite;
  window.saveApiConfig = function () {
    apiConfig.url = "Supabase";
    apiConfig.key = "";
    apiConfig.autoSync = true;
    setupAutoSyncTimer();
    saveAll();
    setSyncStatus("live");
    showToast("POS is connected to your signed-in aleeshopping shop.");
  };
  window.toggleAutoSync = function () {
    apiConfig.autoSync = document.getElementById("auto-sync-toggle").checked;
    saveAll();
    setupAutoSyncTimer();
  };

  window.addToCartByCode = function (rawCode) {
    let code = String(rawCode || "").trim();
    try {
      const parsed = new URL(code, location.origin);
      code = parsed.searchParams.get("product") || parsed.searchParams.get("sku") ||
        parsed.searchParams.get("barcode") || code;
    } catch (_) {}
    const match = products.find(function (product) {
      return String(product.code).toLowerCase() === code.toLowerCase() ||
        String(product.id) === code;
    });
    if (match) return posOriginalAdd(match.code);
    return showToast("Code '" + code + "' not found in your online shop items.", "error");
  };

  window.addOrUpdateProduct = async function (event) {
    event.preventDefault();
    if (!posShop || !posUser) return showToast("Sign in and open your shop first.", "error");
    const code = document.getElementById("p-code").value.trim();
    const name = document.getElementById("p-name").value.trim();
    const categoryLabel = document.getElementById("p-category").value || "General";
    const supplier = document.getElementById("p-supplier").value.trim() || "ALEE";
    const cost = Number(document.getElementById("p-cost").value) || 0;
    const price = Number(document.getElementById("p-price").value);
    const stock = parseInt(document.getElementById("p-stock").value, 10);
    const current = products.find(function (p) { return p.code.toLowerCase() === code.toLowerCase(); });
    const slug = categoryLabel.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "other";
    const imageUrls = current && current.image_urls && current.image_urls.length
      ? current.image_urls : [new URL("/assets/alee-app-icon-192.png", location.origin).href];
    const payload = {
      name: name,
      price: price,
      wholesale_price: cost,
      offer_price: null,
      stock: stock,
      category: current ? current.dbCategory : "pos-" + slug,
      category_label: categoryLabel,
      description: name + (supplier ? " · " + supplier : ""),
      image_urls: imageUrls,
      pos_sku: code,
      pos_barcode: code,
      pos_supplier: supplier,
      free_shipping: current ? current.free_shipping : false,
      delivery_days: current ? current.delivery_days : null
    };
    try {
      let result;
      if (current) {
        result = await posClient.from("seller_products").update(payload)
          .eq("id", current.id).eq("shop_id", posShop.id).eq("owner_id", posUser.id).select().single();
      } else {
        result = await posClient.from("seller_products").insert(Object.assign({}, payload, {
          owner_id: posUser.id, shop_id: posShop.id
        })).select().single();
      }
      if (result.error) throw result.error;
      event.target.reset();
      await posLoadRemote(true);
      showToast(current ? "Product updated in your online shop." : "Product added to your online shop.");
    } catch (error) {
      showToast("Could not save the product. " + (error.message || "Run the ALEE POS SQL file first."), "error");
    }
  };

  window.adjustStock = async function (code, delta) {
    const product = products.find(function (p) { return p.code === code; });
    if (!product || !posShop || !posUser) return;
    const stock = Math.max(0, Number(product.stock) + Number(delta));
    const result = await posClient.from("seller_products").update({ stock: stock })
      .eq("id", product.id).eq("shop_id", posShop.id).eq("owner_id", posUser.id);
    if (result.error) return showToast("Could not update stock. " + result.error.message, "error");
    await posLoadRemote(true);
  };

  window.deleteProduct = function (code) {
    showConfirm("Delete product " + code + " from your online shop?", async function () {
      const product = products.find(function (p) { return p.code === code; });
      if (!product) return;
      const result = await posClient.from("seller_products").delete()
        .eq("id", product.id).eq("shop_id", posShop.id).eq("owner_id", posUser.id);
      if (result.error) return showToast("Could not delete the product. " + result.error.message, "error");
      await posLoadRemote(true);
      showToast("Product removed from your online shop.");
    });
  };

  window.checkoutSale = async function () {
    if (!cart.length) return showToast("Cart is empty!", "error");
    if (!posShop || !posUser) return showToast("Sign in and open your shop first.", "error");
    const subtotal = cart.reduce(function (sum, item) { return sum + item.price * item.qty; }, 0);
    const costTotal = cart.reduce(function (sum, item) { return sum + item.cost * item.qty; }, 0);
    const itemDiscounts = cart.reduce(function (sum, item) { return sum + (Number(item.itemDiscount) || 0); }, 0);
    const discountInput = Math.max(0, Number(document.getElementById("discount-input").value || 0));
    const discountType = document.getElementById("discount-type").value;
    const orderDiscount = discountType === "%" ? (subtotal - itemDiscounts) * (discountInput / 100) : discountInput;
    const customerId = document.getElementById("pos-customer-select").value;
    const customer = customers.find(function (item) { return item.id === customerId; });
    const pointsUsed = customer && document.getElementById("redeem-points-toggle").checked ? Number(customer.points) || 0 : 0;
    const discount = Math.min(subtotal, itemDiscounts + orderDiscount + pointsUsed);
    const afterDiscount = Math.max(0, subtotal - discount);
    const tax = document.getElementById("pos-tax-toggle").checked
      ? afterDiscount * ((Number(settings.taxRate) || 0) / 100) : 0;
    const total = afterDiscount + tax;
    const method = document.getElementById("payment-method").value;
    const channel = document.getElementById("order-channel").value;
    const cashTendered = method === "Cash" ? Number(document.getElementById("cash-tendered").value || 0) : method === "Split" ? Number(document.getElementById("split-cash").value || 0) : 0;
    const changeAmount = method === "Cash" ? Math.max(0, cashTendered - total) : 0;
    const saleDetails = {
      channel: channel,
      customerId: customerId || null,
      customer: customer ? customer.name + " - " + customer.phone : "Walk-in Customer",
      subtotal: subtotal,
      discount: discount,
      tax: tax,
      profit: afterDiscount - costTotal,
      cashier: activeCashier ? activeCashier.name : (posUser.email || "Shop owner"),
      cashTendered: cashTendered,
      change: changeAmount
    };
    try {
      const result = await posClient.rpc("alee_pos_complete_sale", {
        p_shop_id: posShop.id,
        p_items: cart.map(function (item) {
          const product = products.find(function (p) { return p.code === item.code; });
          return {
            product_id: product ? product.id : null,
            quantity: item.qty,
            item_discount: Number(item.itemDiscount) || 0
          };
        }),
        p_payment_method: method,
        p_received: cashTendered,
        p_details: saleDetails
      });
      if (result.error) throw result.error;
      const sale = posMapSale(result.data);
      if (customer) {
        customer.totalSpent = (customer.totalSpent || 0) + sale.total;
        customer.ordersCount = (customer.ordersCount || 0) + 1;
        const earned = Math.floor(sale.total / (Number(settings.loyaltyRate) || 100));
        customer.points = Math.max(0, (customer.points || 0) - pointsUsed + earned);
      }
      cart = [];
      document.getElementById("discount-input").value = "0";
      document.getElementById("cash-tendered").value = "";
      document.getElementById("redeem-points-toggle").checked = false;
      await saveAll();
      await posLoadRemote(true);
      openReceipt(sale);
      showToast("Bill " + sale.id + " completed!");
    } catch (error) {
      showToast("Sale could not be saved. " + (error.message || "Refresh and check your stock."), "error");
    }
  };

  window.refundOrder = function (saleId) {
    showConfirm("Refund order " + saleId + " and restore items to stock?", async function () {
      const sale = sales.find(function (item) { return item.id === saleId; });
      if (!sale || sale.status === "Refunded") return;
      const dbId = sale.sale_uuid || sale.id;
      const result = await posClient.rpc("alee_pos_refund_sale", {
        p_shop_id: posShop.id,
        p_sale_id: dbId
      });
      if (result.error) return showToast("Refund failed. " + result.error.message, "error");
      await posLoadRemote(true);
      showToast("Order " + saleId + " refunded and stock restored.");
    });
  };

  window.saveAll = posSaveAll;
  window.refreshAll = async function () {
    try {
      await posPendingWrite.catch(function () {});
      await posLoadRemote(true);
    } catch (error) {
      if (typeof setSyncStatus === "function") setSyncStatus("local");
      posToast("Shop sync failed. " + (error.message || "Run the ALEE POS SQL file in Supabase."), "error");
    }
  };
  window.setupAutoSyncTimer = function () {
    if (posTimer) clearInterval(posTimer);
    posTimer = setInterval(function () {
      if (!document.hidden && posUser && !posBusy) posLoadRemote(true).catch(function () {});
    }, 30000);
  };
  window.syncProductsFromWebsite = async function () {
    try { await posLoadRemote(true); posToast("Products synced from your online shop."); }
    catch (error) { posToast("Sync failed. " + (error.message || ""), "error"); }
  };
  window.simulateWebsiteSync = window.syncProductsFromWebsite;

  window.saveApiConfig = function () {
    apiConfig.url = "Supabase";
    apiConfig.key = "";
    apiConfig.autoSync = document.getElementById("auto-sync-toggle").checked;
    apiConfig.intervalMins = Math.max(1, parseInt(document.getElementById("api-interval-input").value, 10) || 1);
    saveAll();
    setupAutoSyncTimer();
    setSyncStatus("live");
    showToast("Using your connected aleeshopping shop.");
  };
  window.toggleAutoSync = function () {
    apiConfig.autoSync = document.getElementById("auto-sync-toggle").checked;
    saveAll();
    setupAutoSyncTimer();
  };

  window.addEventListener("DOMContentLoaded", function () {
    posLoadRemote(true).catch(function (error) {
      posToast("ALEE POS database setup is not ready. Run alee-pos-schema.sql in Supabase. " + (error.message || ""), "error");
    });
    setupAutoSyncTimer();
  });
})();