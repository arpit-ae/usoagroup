import {createEnquiry, deliveryAddress, saveReceipt, confirmPaid, mayReadReceipt, retryMail} from "./store-receipts.js";
import { handleInvoices } from './invoices.js';
import { handleDocuments, documentPage } from './documents-api.js';
var CASHFREE_API_VERSION = "2025-01-01";
var CASHFREE_SANDBOX = "https://sandbox.cashfree.com/pg";
var CASHFREE_PRODUCTION = "https://api.cashfree.com/pg";
var PRODUCTS = {
  honey500: {
    id: "honey500",
    name: "Natural Raw Honey - 500g",
    amount: 399
  },
  apisCeranaColony: {
    id: "apisCeranaColony",
    name: "Apis Cerana Bee Colonies",
    amount: 8e3
  },
  beeHivesBoxes: {
    id: "beeHivesBoxes",
    name: "Bee Hives & Boxes",
    amount: 1e3
  },
  honeyExtractor: {
    id: "honeyExtractor",
    name: "Honey Extractor",
    amount: 8e3
  },
  beekeepingGloves: {
    id: "beekeepingGloves",
    name: "Beekeeping Gloves & Equipment",
    amount: 100
  },
  beeswax1kg: {
    id: "beeswax1kg",
    name: "Pure Beeswax - 1kg",
    amount: 699
  },
  beekeepingToolkits: {
    id: "beekeepingToolkits",
    name: "Beekeeping Toolkits (all)",
    amount: 8e3
  },
  melipheraCeranaColony: {
    id: "melipheraCeranaColony",
    name: "Meliphera Cerana Bee Colonies",
    amount: 1e4
  }
};
function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}

function cashfreeEnvironment(env) {
  const raw = String(env.CASHFREE_ENV || "").trim().toLowerCase();
  if (!raw) return "invalid";
  if (["sandbox", "test", "testing"].includes(raw)) {
    return "sandbox";
  }
  if (["production", "prod", "live"].includes(raw)) {
    return "production";
  }
  return "invalid";
}

function cashfreeBase(env) {
  const mode = cashfreeEnvironment(env);
  if (mode === "production") return CASHFREE_PRODUCTION;
  if (mode === "sandbox") return CASHFREE_SANDBOX;
  return null;
}

function credentialsConfigured(env) {
  return Boolean(
    String(env.CASHFREE_CLIENT_ID || "").trim() && String(env.CASHFREE_CLIENT_SECRET || "").trim()
  );
}

function cashfreeHeaders(env, extra = {}) {
  return {
    "Content-Type": "application/json",
    "Accept": "application/json",
    "x-api-version": CASHFREE_API_VERSION,
    "x-client-id": String(env.CASHFREE_CLIENT_ID || "").trim(),
    "x-client-secret": String(env.CASHFREE_CLIENT_SECRET || "").trim(),
    ...extra
  };
}

function makeOrderId() {
  return `USOA_${Date.now()}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

function validPhone(phone) {
  return /^\d{10}$/.test(String(phone || ""));
}

function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ""));
}

async function createCashfreeOrder(request, env, data, account = null) {
  const environment = cashfreeEnvironment(env);
  if (environment === "invalid") {
    return jsonResponse({
      success: false,
      message: "CASHFREE_ENV must be sandbox or production."
    }, 500);
  }
  const product = Object.hasOwn(PRODUCTS, data?.productId) ? PRODUCTS[data.productId] : null;
  const items = account ? data.items.map(({ id, quantity }) => ({ id, quantity, name: PRODUCTS[id].name, unitPrice: PRODUCTS[id].amount })) : product ? [{ id: product.id, quantity: 1, name: product.name, unitPrice: product.amount }] : [];
  const orderAmount = account ? items.reduce((cents, item) => cents + Math.round(item.unitPrice * 100) * item.quantity, 0) / 100 : product?.amount;
  const orderName = account ? "USOA Group cart" : product?.name;
  if (!orderAmount) {
    return jsonResponse({
      success: false,
      message: "Invalid product."
    }, 400);
  }
  const customer = data?.customer || {};
  const name = String(customer.name || "").trim().slice(0, 100);
  const email = String(account?.email || customer.email || "").trim().toLowerCase();
  const phone = String(customer.phone || "").replace(/\D/g, "");
  if (name.length < 2) {
    return jsonResponse({
      success: false,
      message: "Enter a valid name."
    }, 400);
  }
  if (email.length > 254 || !validEmail(email)) {
    return jsonResponse({
      success: false,
      message: "Enter a valid email address."
    }, 400);
  }
  if (!validPhone(phone)) {
    return jsonResponse({
      success: false,
      message: "Enter a valid 10-digit mobile number."
    }, 400);
  }
  const origin = new URL(request.url).origin;
  const candidate = account ? makeOrderId().replace("USOA_", "USOA_PORTAL_") : makeOrderId();
  const receipt = await saveReceipt(env, "order", data.requestKey, candidate, {
    name,
    email,
    mobile: phone,
    address: deliveryAddress(customer),
    items,
    amount: orderAmount,
    accountId: account?.id || null
  });
  const orderId = receipt.id;
  if (account) {
    await portalOrders(env, "", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates" },
      body: JSON.stringify({ id: orderId, user_id: account.id, items, amount: orderAmount })
    });
  }
  const payload = {
    order_id: orderId,
    order_amount: orderAmount,
    order_currency: "INR",
    customer_details: {
      customer_id: orderId.replace("USOA_", "CUST_"),
      customer_name: name,
      customer_email: email,
      customer_phone: phone
    },
    order_meta: {
      return_url: `${origin}/payment-success.html?order_id=${encodeURIComponent(orderId)}`,
      notify_url: `${origin}/api/cashfree-webhook`
    },
    order_note: orderName,
    order_tags: {
      product_id: account ? "portal-cart" : product.id,
      product_name: orderName
    }
  };
  const response = await fetch(
    `${cashfreeBase(env)}/orders`,
    {
      method: "POST",
      headers: cashfreeHeaders(env, {
        "x-request-id": crypto.randomUUID(),
        "x-idempotency-key": data.requestKey
      }),
      body: JSON.stringify(payload)
    }
  );
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("Cashfree create order failed", response.status, result?.code);
    const upstreamMessage = String(
      result?.message || "Unable to create Cashfree order."
    );
    const authRelated = response.status === 401 || response.status === 403 || /authenticat|credential|client.?id|client.?secret/i.test(upstreamMessage);
    return jsonResponse({
      success: false,
      message: authRelated ? `Cashfree rejected the API credentials for the ${cashfreeEnvironment(env)} environment. Confirm CASHFREE_CLIENT_ID, CASHFREE_CLIENT_SECRET, and CASHFREE_ENV all belong to the same environment. (HTTP ${response.status})` : `${upstreamMessage} (HTTP ${response.status})`,
      error_code: result?.code || result?.type || null,
      cashfree_http_status: response.status
    }, 502);
  }
  if (result.order_id !== orderId || !result.payment_session_id || result.order_currency !== "INR" || Number(result.order_amount) !== orderAmount) {
    return jsonResponse({ success: false, message: "Payment session details could not be verified." }, 502);
  }
  return jsonResponse({
    success: true,
    order_id: result.order_id,
    payment_session_id: result.payment_session_id,
    product: orderName,
    amount: orderAmount,
    payment_environment: environment
  });
}

async function portalOrders(env,query,options){
 const p=JSON.parse(options.body)
 if(options.method==='PATCH')return env.BUSINESS.prepare("UPDATE payment_orders SET payment_status='PAID' WHERE id=?").bind(decodeURIComponent(query.slice(7))).run()
 return env.BUSINESS.prepare('INSERT INTO payment_orders(id,email,items,amount,created) VALUES(?,?,?,?,?)').bind(p.id,p.user_id,JSON.stringify(p.items),p.amount,Date.now()).run()
}
async function portalCheckout(request,env){
 if(request.headers.get('Origin')!==new URL(request.url).origin)return jsonResponse({message:'Invalid origin.'},403)
 const token=request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-usoa-session=([^;]+)/)?.[1]
 const account=await env.VAULT.identity(token||'')
 if(!account)return jsonResponse({message:'Sign in again to check out.'},401)
  const data = await request.json();
  const items = data?.items;
  if (!Array.isArray(items) || !items.length || items.length > 30 || items.some((item) => !item || typeof item.id !== "string" || !Object.hasOwn(PRODUCTS, item.id) || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100) || new Set(items.map((item) => item.id)).size !== items.length) {
    return jsonResponse({ message: "Review the products and quantities in your cart." }, 400);
  }
  return createCashfreeOrder(request, env, data, account);
}

async function getOrderStatus(env, orderId) {
  const response = await fetch(
    `${cashfreeBase(env)}/orders/${encodeURIComponent(orderId)}`,
    {
      method: "GET",
      headers: cashfreeHeaders(env, {
        "x-request-id": crypto.randomUUID()
      })
    }
  );
  const data = await response.json().catch(() => ({}));
  return {
    response,
    data
  };
}

async function verifyWebhookSignature(rawBody, timestamp, signature, secret) {
  if (!timestamp || !signature || !secret) {
    return false;
  }
  const payload = `${timestamp}${rawBody}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    {
      name: "HMAC",
      hash: "SHA-256"
    },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload)
  );
  const binary = String.fromCharCode(
    ...new Uint8Array(digest)
  );
  const expected = btoa(binary);
  return expected === signature;
}

var worker_default = {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(retryMail(env));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/enquiries" && request.method === "POST") {
      try {
        return jsonResponse({ success: true, ...await createEnquiry(request, env) });
      } catch (error2) {
        return jsonResponse({ message: error2.status ? error2.message : "Could not save your enquiry. Please try again." }, error2.status || 503);
      }
    }
    const routes=['/login','/account','/cart','/admin','/admin/login','/portal','/portal.html']
 if(request.method==='GET'&&routes.includes(url.pathname)){
 let dest=url.pathname.startsWith('/portal')?({'admin':'/admin/login','cart':'/cart'}[url.searchParams.get('view')]||'/login'):url.pathname
 return Response.redirect('https://usoagroup.in/commerce'+dest,302)
 }
 if(['/portal.js','/api/portal/config','/api/portal/invite'].includes(url.pathname))return jsonResponse({message:'Use /commerce/login'},410)
 if (url.pathname === "/api/portal/checkout" && request.method === "POST") {
      try {
        return await portalCheckout(request, env);
      } catch (error2) {
        return jsonResponse({ message: error2.status ? error2.message : "Could not start checkout. Please try again." }, error2.status || 503);
      }
    }
    if (url.pathname.startsWith("/api/documents/")) return handleDocuments(request, env);
    const page = documentPage(request, env);
    if (page) return page;
    if (request.method === "OPTIONS") {
      return jsonResponse({ success: true });
    }
    if (url.pathname === "/api/test" && request.method === "GET") {
      const environment = cashfreeEnvironment(env);
      const configured = credentialsConfigured(env);
      const result = {
        success: true,
        provider: "Cashfree",
        environment,
        api_base: cashfreeBase(env),
        credentials_configured: configured,
        authentication_check: "not_run"
      };
      if (url.searchParams.get("verify") === "1") {
        if (environment === "invalid") {
          result.authentication_check = "invalid_environment_setting";
        } else if (!configured) {
          result.authentication_check = "credentials_missing";
        } else {
          try {
            const response = await fetch(
              `${cashfreeBase(env)}/orders/USOA_DIAGNOSTIC_ORDER_NOT_REAL_20261014`,
              {
                method: "GET",
                headers: cashfreeHeaders(env, {
                  "x-request-id": crypto.randomUUID()
                })
              }
            );
            const detail = await response.json().catch(() => ({}));
            result.cashfree_http_status = response.status;
            result.cashfree_code = detail?.code || detail?.type || null;
            result.cashfree_message = detail?.message || null;
            if (response.status === 401 || response.status === 403) {
              result.authentication_check = "rejected";
            } else if (response.status === 404) {
              result.authentication_check = "likely_ok_order_not_found";
            } else if (response.ok) {
              result.authentication_check = "passed";
            } else {
              result.authentication_check = "indeterminate";
            }
          } catch (error2) {
            console.error("Cashfree auth diagnostic failed", error2);
            result.authentication_check = "network_error";
          }
        }
      }
      return jsonResponse(result);
    }
    if (url.pathname === "/api/products" && request.method === "GET") {
      return jsonResponse({
        success: true,
        products: Object.values(PRODUCTS)
      });
    }
    if (url.pathname === "/api/create-order" && request.method === "POST") {
      if (!credentialsConfigured(env)) {
        return jsonResponse({
          success: false,
          message: "Cashfree credentials are not configured."
        }, 500);
      }
      try {
        if (request.headers.get("Origin") !== url.origin) return jsonResponse({ message: "Open checkout on this website." }, 403);
        const data = await request.json();
        return await createCashfreeOrder(
          request,
          env,
          data
        );
      } catch (error2) {
        if (error2.status) return jsonResponse({ message: error2.message }, error2.status);
        console.error(
          "Create order error",
          error2
        );
        return jsonResponse({
          success: false,
          message: "Invalid request or payment service error."
        }, 500);
      }
    }
    if (url.pathname === "/api/order-status" && request.method === "GET") {
      if (cashfreeEnvironment(env) === "invalid") {
        return jsonResponse({
          success: false,
          message: "CASHFREE_ENV must be sandbox or production."
        }, 500);
      }
      if (!credentialsConfigured(env)) {
        return jsonResponse({
          success: false,
          message: "Cashfree credentials are not configured."
        }, 500);
      }
      const orderId = url.searchParams.get("order_id");
      if (!orderId || !/^USOA_[A-Za-z0-9_]+$/.test(orderId)) {
        return jsonResponse({
          success: false,
          message: "Invalid order_id."
        }, 400);
      }
      try {
        const {
          response,
          data
        } = await getOrderStatus(
          env,
          orderId
        );
        if (!response.ok) {
          return jsonResponse({
            success: false,
            message: data?.message || "Unable to fetch order status."
          }, 502);
        }
        let receipt;
        if (data.order_status === "PAID") {
          const confirmation = await confirmPaid(env, orderId, data);
          if (confirmation && await mayReadReceipt(request, confirmation.row)) {
            const { email, items, address } = confirmation.details;
            receipt = { email, items, address, sent: confirmation.sent, office: "usoagroup@gmail.com", from: "sales@usoagroup.in" };
          }
        }
        return jsonResponse({
          success: true,
          receipt,
          order_id: orderId,
          order_status: data.order_status || "UNKNOWN",
          order_amount: data.order_amount,
          order_currency: data.order_currency
        });
      } catch (error2) {
        console.error(
          "Order status error",
          error2
        );
        return jsonResponse({
          success: false,
          message: "Unable to verify payment status."
        }, 502);
      }
    }
    if (url.pathname === "/api/cashfree-webhook" && request.method === "POST") {
      if (!credentialsConfigured(env)) {
        return jsonResponse({
          success: false,
          message: "Webhook is not configured."
        }, 500);
      }
      const rawBody = await request.text();
      const timestamp = request.headers.get(
        "x-webhook-timestamp"
      );
      const signature = request.headers.get(
        "x-webhook-signature"
      );
      const valid = await verifyWebhookSignature(
        rawBody,
        timestamp,
        signature,
        String(env.CASHFREE_CLIENT_SECRET || "").trim()
      );
      if (!valid) {
        return jsonResponse({
          success: false,
          message: "Invalid webhook signature."
        }, 401);
      }
      try {
        const event = JSON.parse(rawBody);
        const orderId = event?.data?.order?.order_id;
        if (event?.data?.payment?.payment_status === "SUCCESS" && typeof orderId === "string" && /^USOA_[A-Za-z0-9_]+$/.test(orderId)) {
          const verified = await getOrderStatus(env, orderId);
          if (!verified.response.ok || verified.data.order_status !== "PAID") return jsonResponse({ message: "Payment verification pending." }, 503);
          await confirmPaid(env, orderId, verified.data);
        }
        if (typeof orderId === "string" && /^USOA_PORTAL_[A-Za-z0-9_]+$/.test(orderId) && event?.data?.payment?.payment_status === "SUCCESS") {
          try {
            await portalOrders(env, "?id=eq." + encodeURIComponent(orderId), {
              method: "PATCH",
              body: JSON.stringify({ payment_status: "PAID" })
            });
          } catch {
            return jsonResponse({ message: "Payment update could not be saved." }, 503);
          }
        }
        console.log(
          "Verified Cashfree webhook",
          JSON.stringify({
            type: event?.type,
            order_id: event?.data?.order?.order_id,
            status: event?.data?.payment?.payment_status
          })
        );
      } catch (error2) {
        console.error(
          "Webhook processing error",
          error2
        );
        return jsonResponse({ message: "Webhook could not be processed." }, 503);
      }
      return jsonResponse({
        success: true
      });
    }
    if (url.pathname === "/api/invoices") return handleInvoices(request, env);
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response(
      "Not Found",
      { status: 404 }
    );
  }
};
export {
  worker_default as default
};

