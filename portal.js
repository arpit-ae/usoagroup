"use strict";

const byId = id => document.getElementById(id);
const view = new URLSearchParams(location.search).get("view");
const admin = view === "admin";
const bucket = "portal-private-pdfs";
const money = new Intl.NumberFormat("en-IN", {style: "currency", currency: "INR"});
const statuses = ["unfulfilled", "processing", "dispatched", "delivered", "cancelled"];
const permissions = ["orders", "documents", "customers"];
const products = new Map();
let client, session, profile, factorId;
let cart = new Map();

function status(message = "") {
  byId("portal-status").textContent = message;
}

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function button(label, action) {
  const node = element("button", label);
  node.type = "button";
  node.onclick = () => perform(node, action);
  return node;
}

async function perform(node, action) {
  node.disabled = true;
  status();
  try {
    await action();
  } catch (error) {
    status(error.message || "The request could not be completed.");
  } finally {
    node.disabled = false;
  }
}

function submit(id, action) {
  byId(id).addEventListener("submit", event => {
    event.preventDefault();
    const form = event.currentTarget;
    perform(form.querySelector("button:not([type=button])"), () => action(new FormData(form), form));
  });
}

async function result(request) {
  const {data, error} = await request;
  if (error) throw error;
  return data;
}

function show(...sections) {
  byId("customer-shortcuts").hidden = !sections.includes("shop");
  for (const id of ["login", "signup", "recovery", "mfa", "shop", "orders", "documents", "customers"]) {
    byId(id).hidden = !sections.includes(id);
  }
}

async function loadCart() {
  const saved = await result(client.from("portal_cart").select("product_id,quantity").eq("user_id", session.user.id));
  cart = new Map(saved.map(row => [row.product_id, row.quantity]));
}

async function setQuantity(id, quantity) {
  if (!session || admin) throw new Error("Sign in to use your cart.");
  const table = client.from("portal_cart");
  await result(quantity
    ? table.upsert({user_id: session.user.id, product_id: id, quantity})
    : table.delete().eq("user_id", session.user.id).eq("product_id", id));
  if (quantity) cart.set(id, quantity);
  else cart.delete(id);
  renderCart();
  const title = quantity ? "Cart updated" : "Item removed";
  status(title + ".");
  await StoreReceipts.dialog(title,[["Product",products.get(id)?.name || id],["Quantity",String(quantity)],["Cart total",byId("cart-total").textContent || money.format(0)]],"Done");
}

function renderCart() {
  const rows = [];
  let total = 0;
  let unavailable = false;
  for (const [id, quantity] of cart) {
    const product = products.get(id);
    const row = element("div", "", "portal-row");
    row.append(element("strong", product?.name || "Unavailable product"));
    if (product) {
      total += product.amount * quantity;
      const input = element("input");
      input.type = "number";
      input.min = "1";
      input.max = "100";
      input.value = quantity;
      input.setAttribute("aria-label", "Quantity for " + product.name);
      input.onchange = () => input.reportValidity() && perform(input, () => setQuantity(id, input.valueAsNumber));
      row.append(input, element("span", money.format(product.amount * quantity)));
    } else unavailable = true;
    row.append(button("Remove", () => setQuantity(id, 0)));
    rows.push(row);
  }
  byId("cart-items").replaceChildren(...(rows.length ? rows : [element("p", "Your cart is empty.")]));
  byId("cart-total").textContent = rows.length ? money.format(total) : "";
  byId("cart-count").textContent = "(" + [...cart.values()].reduce((sum, quantity) => sum + quantity, 0) + ")";
  byId("cart-note").textContent = unavailable ? "Remove unavailable products to continue." : "";
  byId("checkout-form").hidden = !session || !rows.length || unavailable;
}

function can(permission) {
  return profile.role === "owner" || profile.permissions.includes(permission);
}

async function renderOrders() {
  let query = client.from("portal_orders").select("id,items,amount,payment_status,fulfilment_status,created_at")
    .order("created_at", {ascending: false}).limit(100);
  if (!admin) query = query.eq("user_id", session.user.id);
  const rows = (await result(query)).map(order => {
    const row = element("div", "", "portal-row");
    row.append(element("strong", order.id + " · " + money.format(order.amount)),
      element("span", order.items.map(item => item.name + " × " + item.quantity).join(", ")),
      element("span", order.payment_status + " · " + order.fulfilment_status));
    if (admin) {
      const select = element("select");
      select.setAttribute("aria-label", "Fulfilment status for " + order.id);
      select.append(...statuses.map(value => new Option(value, value)));
      select.value = order.fulfilment_status;
      row.append(select, button("Update", async () => {
        await result(client.from("portal_orders").update({fulfilment_status: select.value}).eq("id", order.id).select("id").single());
        await renderOrders();
        await StoreReceipts.dialog("Order updated",[["Order",order.id],["Status",select.value]],"Done");
      }));
    }
    return row;
  });
  byId("order-items").replaceChildren(...(rows.length ? rows : [element("p", "No orders yet.")]));
}

async function renderDocuments() {
  let query = client.from("portal_documents").select("id,title,object_path,user_id").order("created_at", {ascending:false}).limit(100);
  if (!admin) query = query.eq("user_id", session.user.id);
  const rows = (await result(query)).map(doc => {
    const row = element("div", "", "portal-row");
    row.append(element("strong", doc.title), button("Download PDF", async () => {
      const file = await result(client.storage.from(bucket).download(doc.object_path));
      const url = URL.createObjectURL(file);
      const link = element("a");
      link.href = url;
      link.download = doc.title + ".pdf";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }));
    if (admin) row.append(button("Revoke access", async () => {
      await result(client.from("portal_documents").delete().eq("id", doc.id).select("id").single());
      await result(client.storage.from(bucket).remove([doc.object_path]));
      await renderDocuments();
    }));
    return row;
  });
  byId("document-items").replaceChildren(...(rows.length ? rows : [element("p", "No assigned documents.")]));
}

async function renderCustomers() {
  const rows = (await result(client.from("portal_profiles").select("user_id,display_name,role,permissions").limit(100))).map(person => {
    const row = element("div", "", "portal-row");
    row.append(element("strong", person.display_name || person.user_id), element("span", person.role));
    if (profile.role !== "owner" || person.role === "owner") return row;
    const role = element("select");
    role.setAttribute("aria-label", "Account role");
    role.append(new Option("Customer", "customer"), new Option("Staff", "staff"));
    role.value = person.role;
    const options = permissions.map(permission => {
      const label = element("label", permission);
      const check = element("input");
      check.type = "checkbox";
      check.checked = person.permissions.includes(permission);
      label.append(check);
      return {permission, label, check};
    });
    row.append(role, ...options.map(option => option.label), button("Save permissions", async () => {
      const selected = role.value === "staff" ? options.filter(option => option.check.checked).map(option => option.permission) : [];
      await result(client.from("portal_profiles").update({role: role.value, permissions: selected}).eq("user_id", person.user_id).select("user_id").single());
      await renderCustomers();
      await StoreReceipts.dialog("Permissions saved",[["Account",person.display_name || person.user_id],["Role",role.value]],"Done");
    }));
    return row;
  });
  byId("customer-items").replaceChildren(...rows);
}

async function openPortal() {
  session = (await result(client.auth.getSession())).session;
  byId("logout").hidden = !session;
  byId("portal-title").textContent = admin ? "Administration" : "Customer account";
  show(...(!session ? ["login"] : []));
  if (!session) return;
  profile = await result(client.from("portal_profiles").select("role,permissions").eq("user_id", session.user.id).maybeSingle());
  if (!profile) {
    await result(client.from("portal_profiles").insert({user_id: session.user.id, display_name: (session.user.user_metadata?.full_name || session.user.email || "").slice(0, 100)}));
    profile = {role: "customer", permissions: []};
  }
  if (!admin) {
    await loadCart();
    renderCart();
    show("shop", "orders", "documents");
    if (view === "cart") byId("shop").scrollIntoView();
    await Promise.all([renderOrders(), renderDocuments()]);
    return;
  }
  if (profile.role === "customer") {
    status("This account does not have admin access.");
    return;
  }
  const level = await result(client.auth.mfa.getAuthenticatorAssuranceLevel());
  if (level.currentLevel !== "aal2") {
    const factors = await result(client.auth.mfa.listFactors());
    factorId = factors.totp[0]?.id;
    if (!factorId) {
      for (const factor of factors.all.filter(item => item.factor_type === "totp" && item.status === "unverified")) {
        await result(client.auth.mfa.unenroll({factorId: factor.id}));
      }
      const factor = await result(client.auth.mfa.enroll({factorType: "totp", issuer: "USOA Group"}));
      factorId = factor.id;
      byId("mfa-qr").src = factor.totp.qr_code;
      byId("mfa-qr").hidden = false;
    }
    show("mfa");
    return;
  }
  show(...permissions.filter(can));
  byId("orders-title").textContent = "Customer orders";
  byId("documents-title").textContent = "Customer documents";
  byId("document-form").hidden = !can("documents");
  byId("invite-form").hidden = profile.role !== "owner";
  await Promise.all([can("orders") && renderOrders(), can("documents") && renderDocuments(), can("customers") && renderCustomers()]);
}

async function checkout(fields) {
  const customer = {...Object.fromEntries(fields), email:session.user.email};
  const items = Array.from(cart, ([id, quantity]) => ({id, quantity}));
  const lines = items.map(item => products.get(item.id).name+" × "+item.quantity).join(", ");
  const form = byId("checkout-form");
  const requestKey = StoreReceipts.requestKey(form,{items,customer});
  if (!await StoreReceipts.reviewOrder(customer,lines,byId("cart-total").textContent)) return;
  if (typeof window.Cashfree !== "function") {
    await new Promise((resolve, reject) => {
      const sdk = document.createElement("script");
      sdk.src = "https://sdk.cashfree.com/js/v3/cashfree.js";
      sdk.onload = resolve;
      sdk.onerror = () => reject(new Error("Payment service could not load. Please try again."));
      document.head.append(sdk);
    });
  }
  if (typeof window.Cashfree !== "function") throw new Error("Payment service could not start.");
  const response = await fetch("/api/portal/checkout", {
    method: "POST",
    headers: {"Content-Type": "application/json", Authorization: "Bearer " + session.access_token},
    body: JSON.stringify({items,customer,requestKey})
  });
  const order = await response.json();
  if (!response.ok || !order.payment_session_id) throw new Error(order.message || "Checkout is unavailable.");
  StoreReceipts.receiptToken(order.order_id, requestKey);
  const gateway = window.Cashfree({mode: order.payment_environment});
  const checkoutResult = await gateway.checkout({paymentSessionId: order.payment_session_id, redirectTarget: "_self"});
  if (checkoutResult?.error) throw new Error(checkoutResult.error.message || "Payment could not be opened.");
}

async function start() {
  byId("portal-title").textContent = admin ? "Admin login" : "Customer account";
  const catalogue = await fetch("/api/products").then(response => response.json()).catch(() => ({}));
  for (const product of catalogue.products || []) {
    products.set(product.id, product);
    const card = element("div", "", "portal-card");
    card.append(element("strong", product.name), element("span", money.format(product.amount)),
      button("Add to cart", () => setQuantity(product.id, Math.min(100, (cart.get(product.id) || 0) + 1))));
    byId("shop-items").append(card);
  }
  const response = await fetch("/api/portal/config");
  if (!response.ok) {
    show("login");
    status("Sign-in will open once account setup is complete.");
    return;
  }
  const config = await response.json();
  const recovery = /(?:^|[&#])type=(?:invite|recovery)(?:&|$)/.test(location.hash);
  client = window.supabase.createClient(config.url, config.publishableKey, {
    auth: {storageKey: "usoa-portal-auth", detectSessionInUrl: true}
  });
  byId("signup-prompt").hidden = true;
  byId("login-form").hidden = !admin;
  byId("customer-auth").hidden = admin;
  if (!admin) {
    const redirectTo = location.origin + "/portal" + (view === "cart" ? "?view=cart" : "");
    let pendingEmail = "";
    const emailField = byId("send-code").elements.email;
    emailField.oninput = () => {
      pendingEmail = "";
      byId("verify-code").hidden = true;
      byId("verify-code").reset();
    };
    byId("google-login").onclick = () => perform(byId("google-login"), async () => {
      await result(client.auth.signInWithOAuth({provider:"google",options:{redirectTo}}));
    });
    submit("send-code", async fields => {
      const email = fields.get("email").trim();
      await result(client.auth.signInWithOtp({email,options:{shouldCreateUser:true,emailRedirectTo:redirectTo}}));
      if (email !== emailField.value.trim()) return;
      pendingEmail = email;
      byId("verify-code").hidden = false;
      byId("verify-code").reset();
      byId("verify-code").elements.code.focus();
      status("Check your email for the sign-in code.");
    });
    submit("verify-code", async (fields, form) => {
      if (!pendingEmail || pendingEmail !== emailField.value.trim()) throw new Error("Request a new code.");
      await result(client.auth.verifyOtp({email:pendingEmail,token:fields.get("code").trim(),type:"email"}));
      form.reset();
      pendingEmail = "";
      await openPortal();
    });
  }
  byId("signup-trigger").onclick = () => { status(); show("signup"); };
  byId("signup-back").onclick = () => { status(); show("login"); };
  submit("signup-form", async (fields, form) => {
    const displayName = String(fields.get("display_name") || "").trim();
    const email = String(fields.get("email") || "").trim();
    const password = String(fields.get("password") || "");
    if (displayName.length < 2) throw new Error("Enter your full name.");
    if (password !== fields.get("confirm_password")) throw new Error("Passwords do not match.");
    const data = await result(client.auth.signUp({
      email,
      password,
      options: {
        data: {full_name: displayName},
        emailRedirectTo: location.origin + "/portal.html"
      }
    }));
    form.reset();
    if (data.session) {
      await openPortal();
      status("Your customer account is ready.");
    } else {
      show("login");
      status("Registration submitted. Check your email for a confirmation link, then sign in.");
      byId("login-form").elements.email.value = email;
    }
    await StoreReceipts.dialog("Registration submitted",[["Account email",email]],"Done",false,byId("portal-status").textContent);
  });
  submit("login-form", async fields => {
    await result(client.auth.signInWithPassword(Object.fromEntries(fields)));
    byId("login-form").reset();
    await openPortal();
  });
  byId("reset").onclick = () => perform(byId("reset"), async () => {
    const email = byId("login-form").elements.email;
    if (!email.reportValidity()) return;
    await result(client.auth.resetPasswordForEmail(email.value, {redirectTo: location.origin + "/portal.html"}));
    status("If the address has an account, a reset email will arrive shortly.");
    await StoreReceipts.dialog("Password reset requested",[["Email",email.value]],"Done",false,byId("portal-status").textContent);
  });
  submit("recovery-form", async fields => {
    await result(client.auth.updateUser({password: fields.get("password")}));
    history.replaceState(null, "", location.pathname);
    await openPortal();
  });
  submit("mfa-form", async fields => {
    await result(client.auth.mfa.challengeAndVerify({factorId, code: fields.get("code")}));
    await openPortal();
  });
  submit("checkout-form", checkout);
  submit("invite-form", async (fields, form) => {
    const response = await fetch("/api/portal/invite", {
      method: "POST",
      headers: {"Content-Type": "application/json", Authorization: "Bearer " + session.access_token},
      body: JSON.stringify(Object.fromEntries(fields))
    });
    const invitation = await response.json();
    if (!response.ok) throw new Error(invitation.message);
    form.reset();
    status("Invitation sent.");
    await StoreReceipts.dialog("Invitation sent",[["Recipient",fields.get("email")]],"Done");
  });
  submit("document-form", async (fields, form) => {
    const file = fields.get("file");
    if (file.size > 10485760 || file.size < 5 || await file.slice(0, 5).text() !== "%PDF-") throw new Error("Choose a PDF up to 10 MB.");
    const path = crypto.randomUUID() + ".pdf";
    await result(client.storage.from(bucket).upload(path, file, {contentType: "application/pdf"}));
    try {
      await result(client.from("portal_documents").insert({user_id: fields.get("customer").trim(), title: fields.get("title").trim(), object_path: path}));
    } catch (error) {
      await client.storage.from(bucket).remove([path]);
      throw error;
    }
    form.reset();
    await renderDocuments();
  });
  byId("logout").onclick = () => perform(byId("logout"), async () => {
    await result(client.auth.signOut());
    location.reload();
  });
  const initial = (await result(client.auth.getSession())).session;
  if (recovery && initial) {
    show("recovery");
    return;
  }
  client.auth.onAuthStateChange((event, nextSession) => {
    if (event === "TOKEN_REFRESHED") session = nextSession;
    if (event === "PASSWORD_RECOVERY") show("recovery");
  });
  byId("login-fields").disabled = false;
  byId("signup-fields").disabled = false;
  await openPortal();
}

start().catch(error => status(error.message || "The portal is unavailable."));
