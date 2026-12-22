var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// store-receipts.js
var office = "usoagroup@gmail.com";
var uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
var categories = /* @__PURE__ */ new Set(["Honey", "Bee Colony Buy / Sell", "Bee Boxes", "Honey Extractor", "Bee Equipment", "Bee Product", "Wholesale", "Export / Import", "Other"]);
function invalid(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
__name(invalid, "invalid");
function field(value, min, max, label) {
  const text2 = typeof value === "string" ? value.trim() : "";
  if (text2.length < min || text2.length > max) throw invalid("Check " + label + ".");
  return text2;
}
__name(field, "field");
function deliveryAddress(customer) {
  const street = field(customer.street, 5, 220, "the street address");
  const city = field(customer.city, 2, 80, "the town or city");
  const region = field(customer.region, 2, 80, "the state or province");
  const postcode = field(customer.postcode, 3, 12, "the postal code");
  const country = field(customer.country, 2, 80, "the country");
  if (!/^[A-Za-z0-9][A-Za-z0-9 -]{1,10}[A-Za-z0-9]$/.test(postcode) || /^india$/i.test(country) && !/^[1-9]\d{5}$/.test(postcode)) throw invalid("Enter a valid delivery postal code.");
  return [street, city, region, postcode, country].join(", ");
}
__name(deliveryAddress, "deliveryAddress");
async function receiptById(env, id) {
  return env.STORE_RECEIPTS.prepare("SELECT * FROM store_receipts WHERE id=?").bind(id).first();
}
__name(receiptById, "receiptById");
async function hash(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
__name(hash, "hash");
async function saveReceipt(env, kind, key, id, data, source = "") {
  if (!uuid.test(key || "")) throw invalid("Reload the form and try again.");
  const payload = JSON.stringify(data);
  const db = env.STORE_RECEIPTS;
  const keyHash = await hash(key);
  await db.prepare(`INSERT INTO store_receipts (id,kind,request_key,payload,source_hash,state)
    SELECT ?,?,?,?,?,? WHERE ?!='enquiry' OR
    (SELECT COUNT(*) FROM store_receipts WHERE source_hash=? AND created_at>unixepoch()-3600)<8
    ON CONFLICT(request_key) DO NOTHING`).bind(id, kind, keyHash, payload, source, kind === "order" ? "awaiting_payment" : "ready", kind, source).run();
  const row = await db.prepare("SELECT * FROM store_receipts WHERE request_key=?").bind(keyHash).first();
  if (!row) throw invalid("Too many enquiries. Please try again later.", 429);
  if (row.payload !== payload || row.kind !== kind) throw invalid("This form has changed. Review it and try again.", 409);
  return row;
}
__name(saveReceipt, "saveReceipt");
async function mayReadReceipt(request, row) {
  const token = request.headers.get("X-Receipt-Key");
  return Boolean(row && uuid.test(token || "") && await hash(token) === row.request_key);
}
__name(mayReadReceipt, "mayReadReceipt");
async function createEnquiry(request, env) {
  if (request.headers.get("Origin") !== new URL(request.url).origin) throw invalid("Open the enquiry form on this website.", 403);
  const body = await request.json().catch(() => {
    throw invalid("Check the enquiry form.");
  });
  if (body.website) throw invalid("Unable to accept this enquiry.");
  const email = field(body.email, 3, 254, "the email address").toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) throw invalid("Enter a valid email address.");
  if (!categories.has(body.requirement)) throw invalid("Select a requirement.");
  const data = {
    name: field(body.name, 2, 100, "your name"),
    email,
    mobile: field(body.mobile, 6, 30, "the mobile number"),
    requirement: body.requirement,
    quantity: field(body.quantity, 0, 90, "the quantity"),
    location: field(body.location, 0, 120, "the delivery location"),
    message: field(body.message, 2, 1200, "the message")
  };
  const source = await hash("enquiry:" + (request.headers.get("CF-Connecting-IP") || email));
  const row = await saveReceipt(env, "enquiry", body.requestKey, "ENQ-" + crypto.randomUUID().slice(0, 13).toUpperCase(), data, source);
  const sent = await sendReceipt(env, row);
  return { id: row.id, email, office, from: "contact@usoagroup.in", sent };
}
__name(createEnquiry, "createEnquiry");
function messages(row) {
  const d = JSON.parse(row.payload);
  const order = row.kind === "order";
  const from = order ? "sales@usoagroup.in" : "contact@usoagroup.in";
  const heading = order ? "Order confirmation" : "Enquiry received";
  const subject = heading + " \xB7 " + row.id;
  const summary = order ? [
    ...d.items.map((i) => i.name + " \xD7 " + i.quantity + " \xB7 INR " + (i.quantity * i.unitPrice).toFixed(2)),
    "Total paid: INR " + d.amount.toFixed(2),
    "Delivery address: " + d.address
  ].join("\n") : "Requirement: " + d.requirement;
  const base = { from: "USOA GROUP <" + from + ">", subject };
  return [
    { ...base, to: [d.email], reply_to: from, text: (order ? "Thank you for your order. Cashfree has confirmed your payment." : "Thank you for your enquiry. Our team will reply by email.") + "\n\nReference: " + row.id + "\n" + summary + "\n\nUSOA GROUP\n" + from },
    { ...base, to: [office], reply_to: d.email, text: heading + "\nReference: " + row.id + "\nCustomer: " + d.name + "\nEmail: " + d.email + "\nPhone: " + d.mobile + "\n" + summary + (order ? "" : "\nQuantity: " + (d.quantity || "\u2014") + "\nLocation: " + (d.location || "\u2014") + "\nMessage: " + d.message) }
  ];
}
__name(messages, "messages");
async function sendReceipt(env, row) {
  if (row.state === "sent") return true;
  if (row.state !== "ready") return false;
  const db = env.STORE_RECEIPTS;
  const claim = await db.prepare(`UPDATE store_receipts SET attempts=attempts+1, next_attempt=unixepoch()+min(21600,60*(1<<min(attempts,8)))
    WHERE id=? AND state='ready' AND next_attempt<=unixepoch()`).bind(row.id).run();
  if (!claim.meta.changes) return (await receiptById(env, row.id)).state === "sent";
  try {
    const response = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.STORE_RECEIPT_MAIL_KEY,
        "Content-Type": "application/json",
        "Idempotency-Key": "usoa/" + row.id
      },
      body: JSON.stringify(messages(row))
    });
    const result = await response.json();
    if (!response.ok || result.data?.length !== 2 || !result.data.every((m) => m.id)) {
      console.error("Receipt mail deferred", row.id, response.status, result.name || "unconfirmed");
      return false;
    }
    await db.prepare("UPDATE store_receipts SET state='sent',mail_ids=? WHERE id=?").bind(JSON.stringify(result.data.map((m) => m.id)), row.id).run();
    return true;
  } catch {
    console.error("Receipt mail unavailable", row.id);
    return false;
  }
}
__name(sendReceipt, "sendReceipt");
async function confirmPaid(env, id, payment) {
  let row = await receiptById(env, id);
  if (!row) return null;
  const details = JSON.parse(row.payload);
  if (row.kind !== "order" || payment.order_id !== id || payment.order_status !== "PAID" || payment.order_currency !== "INR" || Math.round(Number(payment.order_amount) * 100) !== Math.round(details.amount * 100)) throw invalid("Payment details could not be matched.", 502);
  if (row.state === "awaiting_payment") {
    await env.STORE_RECEIPTS.prepare("UPDATE store_receipts SET state='ready' WHERE id=? AND state='awaiting_payment'").bind(id).run();
    row = await receiptById(env, id);
  }
  return { sent: await sendReceipt(env, row), row, details };
}
__name(confirmPaid, "confirmPaid");
async function retryMail(env) {
  const pending = await env.STORE_RECEIPTS.prepare("SELECT * FROM store_receipts WHERE state='ready' AND next_attempt<=unixepoch() ORDER BY next_attempt,created_at LIMIT 15").all();
  for (const row of pending.results) await sendReceipt(env, row);
}
__name(retryMail, "retryMail");

// invoices.js
var MAX_BODY = 3 * 1024 * 1024;
var uuid2 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var fieldNames = "title company address ie gst fssai uam apeda mandi nbb nbbreg phone mobile email buyer buyeraddr exim pan supply inv code dispatchThrough vehicleNo freight payment incoterms loading discharge shipment contact contactno bankname account branch ifsc adcode swift jurisdiction website supplyType exportTax nameFont date".split(" ");
var rowNames = "desc hsn qty unit rate gst packs range netWt grossWt".split(" ");
function reply(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
__name(reply, "reply");
function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
__name(validDate, "validDate");
function text(value) {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}
__name(text, "text");
function validateInvoice(data) {
  const doc = data?.document;
  if (!doc || !doc.fields || !Array.isArray(doc.rows)) throw new Error("Invoice details are required.");
  const fields = Object.fromEntries(fieldNames.map((k) => [k, text(doc.fields[k])]));
  const number = text(data.invoice_number), date = text(data.invoice_date);
  if (!number || number.length > 100 || /[\x00-\x1f]/.test(number)) throw new Error("Enter an invoice number (up to 100 characters).");
  if (!validDate(date)) throw new Error("Enter a valid invoice date.");
  if (!fields.buyer || !fields.buyeraddr) throw new Error("Enter the buyer name and address.");
  if (fields.buyer.length > 300 || Object.values(fields).some((v) => v.length > 1e4)) throw new Error("Invoice text is too long.");
  if (!doc.rows.length || doc.rows.length > 200) throw new Error("Add between 1 and 200 items.");
  const rows = doc.rows.map((row, i) => {
    const r = Object.fromEntries(rowNames.map((k) => [k, text(row?.[k])]));
    if (!r.desc || r.desc.length > 1e4 || !r.qty || !Number.isFinite(Number(r.qty)) || Number(r.qty) <= 0 || !r.rate || !Number.isFinite(Number(r.rate)) || Number(r.rate) < 0 || !Number.isFinite(Number(r.gst)) || Number(r.gst) < 0 || Number(r.gst) > 100) throw new Error(`Item ${i + 1}: enter a description, positive quantity, non-negative rate and valid GST.`);
    if (Object.values(r).some((v) => v.length > 1e4) || !Number.isFinite(Number(r.qty) * Number(r.rate))) throw new Error(`Item ${i + 1} is too large.`);
    return r;
  });
  if (fields.freight && (!Number.isFinite(Number(fields.freight)) || Number(fields.freight) < 0)) throw new Error("Freight must be a non-negative amount.");
  const sig = doc.sig || null;
  if (sig && (typeof sig !== "string" || sig.length > 28e5 || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(sig))) throw new Error("Use a smaller PNG or JPG signature.");
  fields.inv = number;
  fields.date = date;
  fields.title = fields.title || "COMMERCIAL INVOICE";
  return { invoice_number: number, invoice_date: date, buyer_name: fields.buyer, document: { fields, rows, sig } };
}
__name(validateInvoice, "validateInvoice");
async function database(env,q,init={}){
 const db=env.BUSINESS, ok=body=>({response:{ok:true,status:200},body})
 const eq=k=>q.get(k)?.slice(3)
 if(init.method==='GET'){
 if(q.has('id')||q.has('invoice_number')){
 const field=q.has('id')?'id':'invoice_number'
 const row=await db.prepare('SELECT * FROM business_invoices WHERE '+field+'=?').bind(eq(field)).first()
 if(!row)return ok([])
 row.document=JSON.parse(new TextDecoder().decode(await env.VAULT.read(row.pointer)))
 delete row.pointer
 return ok([row])
 }
 const term=(q.get('or')||'').split('*')[1]?.replaceAll('\\_','_')||''
 return ok((await db.prepare('SELECT id,invoice_number,invoice_date,buyer_name,updated_at FROM business_invoices WHERE instr(lower(invoice_number),lower(?)) OR instr(lower(buyer_name),lower(?)) ORDER BY updated_at DESC,id DESC LIMIT 31 OFFSET ?').bind(term,term,Number(q.get('offset'))).all()).results)
 }
 const p=JSON.parse(init.body), id=eq('id')||crypto.randomUUID()
 const updated_at=new Date(Math.max(Date.now(),(Date.parse(eq('updated_at'))||0)+1)).toISOString()
 const pointer=await env.VAULT.save(new TextEncoder().encode(JSON.stringify(p.document)))
 const args=[p.invoice_number,p.invoice_date,p.buyer_name,updated_at,pointer,id]
 try{
 const st=init.method==='POST'?db.prepare('INSERT INTO business_invoices(invoice_number,invoice_date,buyer_name,updated_at,pointer,id) VALUES(?,?,?,?,?,?)').bind(...args):
 db.prepare('UPDATE business_invoices SET invoice_number=?,invoice_date=?,buyer_name=?,updated_at=?,pointer=? WHERE id=? AND updated_at=?').bind(...args,eq('updated_at'))
 const result=await st.run()
 return ok(result.meta.changes?[{...p,id,updated_at}]:[])
 }catch(e){if(/UNIQUE constraint/i.test(e.message))return {response:{status:409}};throw e}
}
__name(database, "database");
async function handleInvoices(request, env) {
  const url = new URL(request.url);
  if (![env.INVOICE_ACCESS_CODE].every((v) => typeof v === "string" && v.trim())) return reply({ success: false, message: "Invoice storage is not configured. Contact the site administrator." }, 503);
  if (request.headers.get("x-invoice-access-code") !== env.INVOICE_ACCESS_CODE) return reply({ success: false, message: "Incorrect invoice access code. Please try again." }, 401);
  if (request.headers.get("Origin") && request.headers.get("Origin") !== url.origin) return reply({ success: false, message: "Use the invoice page on this website." }, 403);
  try {
    if (request.method === "GET") {
      const id = url.searchParams.get("id"), number = url.searchParams.get("number");
      const params = new URLSearchParams();
      if (id || number) {
        if (id && !uuid2.test(id)) return reply({ success: false, message: "Invalid invoice ID." }, 400);
        params.set("select", "*");
        params.set(id ? "id" : "invoice_number", "eq." + (id || number));
        params.set("limit", "1");
      } else {
        const offset = Math.max(0, Math.min(1e6, parseInt(url.searchParams.get("offset"), 10) || 0));
        const q = (url.searchParams.get("q") || "").slice(0, 100).replace(/[^\p{L}\p{N}\s/_.-]/gu, " ").trim();
        params.set("select", "id,invoice_number,invoice_date,buyer_name,updated_at");
        params.set("order", "updated_at.desc,id.desc");
        params.set("limit", "31");
        params.set("offset", String(offset));
        if (q) params.set("or", `(invoice_number.ilike.*${q.replace(/_/g, "\\_")}*,buyer_name.ilike.*${q.replace(/_/g, "\\_")}*)`);
      }
      const { response, body } = await database(env, params, { method: "GET" });
      if (!response.ok || !Array.isArray(body)) return reply({ success: false, message: "Could not read saved invoices. Please retry." }, 502);
      return reply({ success: true, invoices: body.slice(0, 30), has_more: body.length > 30 });
    }
    if (request.method === "POST" || request.method === "PATCH") {
      if (Number(request.headers.get("content-length")) > MAX_BODY) return reply({ success: false, message: "Invoice is too large. Use a smaller signature image." }, 413);
      const raw = await request.text();
      if (new TextEncoder().encode(raw).length > MAX_BODY) return reply({ success: false, message: "Invoice is too large. Use a smaller signature image." }, 413);
      let data, payload;
      try {
        data = JSON.parse(raw);
        payload = validateInvoice(data);
      } catch (e) {
        return reply({ success: false, message: e instanceof SyntaxError ? "Invalid invoice data." : e.message }, 400);
      }
      const params = new URLSearchParams({ select: "*" });
      if (request.method === "PATCH") {
        if (!uuid2.test(data.id || "") || typeof data.updated_at !== "string" || !Number.isFinite(Date.parse(data.updated_at))) return reply({ success: false, message: "Reopen the saved invoice before updating it." }, 400);
        params.set("id", "eq." + data.id);
        params.set("updated_at", "eq." + data.updated_at);
      }
      const { response, body } = await database(env, params, { method: request.method, headers: { Prefer: "return=representation" }, body: JSON.stringify(payload) });
      if (response.status === 409) return reply({ success: false, message: "This invoice number already exists. Open it from Saved Invoices to edit it, or choose a new number." }, 409);
      if (!response.ok || !Array.isArray(body)) return reply({ success: false, message: "Could not save the invoice. Please retry." }, 502);
      if (!body[0]) return reply({ success: false, message: "This invoice changed on another device. Reopen it before saving; your current draft is still here." }, 409);
      return reply({ success: true, invoice: body[0] }, request.method === "POST" ? 201 : 200);
    }
    return reply({ success: false, message: "Method not allowed." }, 405);
  } catch {
    return reply({ success: false, message: "Invoice storage could not be reached. Your draft is still in this browser; please retry." }, 502);
  }
}
__name(handleInvoices, "handleInvoices");

// documents-api.js
var MAX_FILE = 10 * 1024 * 1024;
var TYPES = ["application/pdf", "image/jpeg", "image/png"];
var ITERATIONS = 1e5;
var encoder = new TextEncoder();
var cookieName = "__Host-docs-session";
var uuid3 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var commonHeaders = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" };
function reply2(data, status = 200, extra = {}) {
  return Response.json(data, { status, headers: { ...commonHeaders, ...extra } });
}
__name(reply2, "reply");
function error(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
__name(error, "error");
function b64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
__name(b64, "b64");
function unb64(value) {
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}
__name(unb64, "unb64");
function equal(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}
__name(equal, "equal");
async function hmac(value, secret) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}
__name(hmac, "hmac");
async function derive(pin, salt, pepper) {
  const keyed = await hmac("pin:" + pin, pepper);
  const key = await crypto.subtle.importKey("raw", keyed, "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS }, key, 256));
}
__name(derive, "derive");
async function hashDocumentPin(pin, pepper) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256-peppered$${ITERATIONS}$${b64(salt)}$${b64(await derive(pin, salt, pepper))}`;
}
__name(hashDocumentPin, "hashDocumentPin");
async function verifyPin(pin, hash2, pepper) {
  const [algorithm, iterations, salt, value] = String(hash2).split("$");
  if (algorithm !== "pbkdf2-sha256-peppered" || Number(iterations) !== ITERATIONS) return false;
  try {
    return equal(await derive(pin, unb64(salt), pepper), unb64(value));
  } catch {
    return false;
  }
}
__name(verifyPin, "verifyPin");
function config(env){
 if(!env.VAULT||!env.BUSINESS||!env.DOCS_ADMIN_UPIN_HASH||!env.DOCS_VPIN_LOOKUP_KEY)throw error('Service unavailable',503)
 return {db:env.BUSINESS,drive:env.VAULT,pepper:env.DOCS_VPIN_LOOKUP_KEY}
}
async function limitedBody(request, limit) {
  if (Number(request.headers.get("content-length")) > limit) throw error("Request is too large.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw error("Request body is required.");
  const parts = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) throw error("Request is too large.", 413);
      parts.push(value);
    }
  } catch (e) {
    await reader.cancel().catch(() => {
    });
    throw e;
  }
  return new Blob(parts);
}
__name(limitedBody, "limitedBody");
async function rateLimit(request, c, action, pinHash = "") {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = b64(await hmac("ip:" + ip, c.pepper));
  for(const value of [key,pinHash].filter(Boolean)){
 const now=Date.now(), tag='docs:'+action+':'+value+':'+Math.floor(now/600000)
 const r=await c.db.prepare('INSERT INTO limits VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET n=n+1 RETURNING n').bind(tag,now+600000).first()
 if(r.n>10)throw error('Too many attempts. Please try again in 10 minutes.',429)
 }
}
__name(rateLimit, "rateLimit");
function pinValid(pin) {
  return typeof pin === "string" && /^[A-Za-z0-9!@#$%^&*_-]{8,64}$/.test(pin);
}
__name(pinValid, "pinValid");
function detectDocumentType(bytes) {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b)) return "image/png";
  if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes.at(-2) === 255 && bytes.at(-1) === 217) return "image/jpeg";
  if (bytes.length >= 10 && new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-" && new TextDecoder().decode(bytes.slice(-1024)).includes("%%EOF")) return "application/pdf";
  return null;
}
__name(detectDocumentType, "detectDocumentType");
function safeName(name, type) {
  const ext = type === "application/pdf" ? "pdf" : type === "image/png" ? "png" : "jpg";
  const stem = String(name || "document").replace(/\.[^.]*$/, "").replace(/[^a-z0-9_-]/gi, "-").replace(/-+/g, "-").slice(0, 70) || "document";
  return stem + "." + ext;
}
__name(safeName, "safeName");
function objectPath(c, path) {
  return "/storage/v1/object/" + encodeURIComponent(c.bucket) + "/" + path.split("/").map(encodeURIComponent).join("/");
}
__name(objectPath, "objectPath");
async function upload(request, env, c) {
  await rateLimit(request, c, "upload");
  const body = await limitedBody(request, MAX_FILE + 65536);
  let form;
  try {
    form = await new Response(body, { headers: { "Content-Type": request.headers.get("content-type") || "" } }).formData();
  } catch {
    throw error("Invalid upload form.");
  }
  if ([...form.keys()].sort().join(",") !== "document,upin,vpin") throw error("Provide UPIN, VPIN and one document.");
  const upin = form.get("upin"), vpin = form.get("vpin"), file = form.get("document");
  if (!pinValid(upin) || !pinValid(vpin)) throw error("PINs must be 8\u201364 characters using letters, numbers or !@#$%^&*_- .");
  if (!await verifyPin(upin, env.DOCS_ADMIN_UPIN_HASH, c.pepper)) throw error("Upload authorization was not accepted.", 401);
  if (upin === vpin) throw error("Use a VPIN different from the admin UPIN.");
  if (typeof file?.arrayBuffer !== "function" || !file.size || file.size > MAX_FILE || !TYPES.includes(file.type)) throw error("Choose a PDF, JPG or PNG up to 10 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer()), type = detectDocumentType(bytes);
  if (type !== file.type) throw error("File content does not match PDF, JPG or PNG.");
  const id = crypto.randomUUID(), name = safeName(file.name, type), path = id + "/" + name;
  const record = { id, storage_path: path, original_name: name, content_type: type, bytes: file.size, vpin_lookup_hash: b64(await hmac("lookup:" + vpin, c.pepper)), vpin_hash: await hashDocumentPin(vpin, c.pepper), ready: false };
  const pointer=await c.drive.save(bytes)
 try{await c.db.prepare('INSERT INTO business_documents(id,vpin_lookup_hash,vpin_hash,original_name,content_type,pointer) VALUES(?,?,?,?,?,?)').bind(id,record.vpin_lookup_hash,record.vpin_hash,name,type,pointer).run()}
 catch(e){if(/UNIQUE constraint/i.test(e.message))throw error('That VPIN is already in use.',409);throw e}
 return reply2({ success: true, message: "Document uploaded." }, 201);
}
__name(upload, "upload");
async function verify(request, env, c) {
  await rateLimit(request, c, "verify");
  let input;
  try {
    input = JSON.parse(await (await limitedBody(request, 1024)).text());
  } catch (e) {
    if (e.status) throw e;
    throw error("Invalid request.");
  }
  if (!pinValid(input?.vpin)) throw error("Enter a valid VPIN (8\u201364 characters).");
  const lookup = b64(await hmac("lookup:" + input.vpin, c.pepper));
  await rateLimit(request, c, "pin", lookup);
  const doc=await c.db.prepare('SELECT id,original_name,content_type,vpin_hash FROM business_documents WHERE vpin_lookup_hash=?').bind(lookup).first()
 if (!await verifyPin(input.vpin, doc?.vpin_hash || env.DOCS_ADMIN_UPIN_HASH, c.pepper) || !doc) throw error("VPIN was not accepted.", 404);
  const session = b64(crypto.getRandomValues(new Uint8Array(32))), expires = Date.now() + 3e5;
  const payload = b64(encoder.encode(JSON.stringify({ id: doc.id, expires, session: b64(await hmac("session:" + session, c.pepper)) })));
  const token = payload + "." + b64(await hmac("view:" + payload, c.pepper));
  const url = "/api/documents/view?token=" + token;
  return reply2({ success: true, fileName: doc.original_name, contentType: doc.content_type, documentUrl: url, downloadUrl: url + "&download=1", expiresAt: expires }, 200, { "Set-Cookie": `${cookieName}=${session}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=300` });
}
__name(verify, "verify");
async function view(request, c) {
  const url = new URL(request.url), token = url.searchParams.get("token") || "";
  if (token.length > 1024) throw error("Document access has expired. Verify the VPIN again.", 401);
  const [payload, signature, ...rest] = token.split(".");
  const session = request.headers.get("cookie")?.split(";").map((v) => v.trim()).find((v) => v.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  let data;
  try {
    data = JSON.parse(new TextDecoder().decode(unb64(payload)));
  } catch {
    throw error("Verify the VPIN to view this document.", 401);
  }
  let signatureBytes;
  try {
    signatureBytes = unb64(signature || "");
  } catch {
    throw error("Verify the VPIN again.", 401);
  }
  if (rest.length || !session || !uuid3.test(data.id) || !Number.isFinite(data.expires) || data.expires < Date.now() || data.expires > Date.now() + 3e5 || !equal(await hmac("view:" + payload, c.pepper), signatureBytes) || data.session !== b64(await hmac("session:" + session, c.pepper))) throw error("Document access has expired. Verify the VPIN again.", 401);
  const doc=await c.db.prepare('SELECT pointer,original_name,content_type FROM business_documents WHERE id=?').bind(data.id).first()
 if(!doc||!TYPES.includes(doc.content_type))throw error('Document unavailable.',404)
 const bytes=new Uint8Array(await c.drive.read(doc.pointer)), n=bytes.length
 const range=request.headers.get('Range'), match=range?.match(/^bytes=(\d+)-(\d*)$/)
 const start=Number(match?.[1]||0),end=Math.min(n-1,Number(match?.[2]||n-1))
 if(range&&(!match||start>end))return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+n}})
 const file=new Response(bytes.slice(start,end+1),{status:range?206:200,headers:{'Content-Length':String(end-start+1),'Accept-Ranges':'bytes',...(range?{'Content-Range':'bytes '+start+'-'+end+'/'+n}:{})}})
 const headers = new Headers({ ...commonHeaders, "Content-Type": doc.content_type, "Content-Disposition": `${url.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename="${safeName(doc.original_name, doc.content_type)}"`, "Cross-Origin-Resource-Policy": "same-origin", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'; sandbox" });
  for (const key of ["Content-Length", "Content-Range", "Accept-Ranges"]) if (file.headers.has(key)) headers.set(key, file.headers.get(key));
  return new Response(file.body, { status: file.status, headers });
}
__name(view, "view");
async function handleDocuments(request, env) {
  try {
    const url = new URL(request.url);
    if (request.headers.get("Origin") && request.headers.get("Origin") !== url.origin) throw error("Use the document centre on this website.", 403);
    if (request.headers.get("Sec-Fetch-Site") === "cross-site") throw error("Use the document centre on this website.", 403);
    const routes = { "/api/documents/upload": upload, "/api/documents/verify": verify };
    if (url.pathname === "/api/documents/view") {
      if (request.method !== "GET") return reply2({ success: false, message: "Method not allowed." }, 405, { Allow: "GET" });
      return await view(request, config(env));
    }
    if (!routes[url.pathname]) throw error("Not found.", 404);
    if (request.method !== "POST") return reply2({ success: false, message: "Method not allowed." }, 405, { Allow: "POST" });
    return await routes[url.pathname](request, env, config(env));
  } catch (e) {
    return reply2({ success: false, message: e.status ? e.message : "Document service could not be reached. Please retry." }, e.status || 502, e.status === 429 ? { "Retry-After": "600" } : {});
  }
}
__name(handleDocuments, "handleDocuments");
function documentPage(request, env) {
  const url = new URL(request.url), pages = { "/documents": "/documents.html", "/upload": "/upload.html", "/verify": "/verify.html" };
  if (!pages[url.pathname] && !Object.values(pages).includes(url.pathname)) return null;
  return (async () => {
    const asset = await env.ASSETS.fetch(new Request(url, { method: request.method, headers: request.headers }));
    const headers = new Headers(asset.headers);
    for (const [k, v] of Object.entries(commonHeaders)) headers.set(k, v);
    headers.set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' blob:; frame-src 'self'; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'");
    return new Response(asset.body, { status: asset.status, headers });
  })();
}
__name(documentPage, "documentPage");

// worker.js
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
__name(jsonResponse, "jsonResponse");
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
__name(cashfreeEnvironment, "cashfreeEnvironment");
function cashfreeBase(env) {
  const mode = cashfreeEnvironment(env);
  if (mode === "production") return CASHFREE_PRODUCTION;
  if (mode === "sandbox") return CASHFREE_SANDBOX;
  return null;
}
__name(cashfreeBase, "cashfreeBase");
function credentialsConfigured(env) {
  return Boolean(
    String(env.CASHFREE_CLIENT_ID || "").trim() && String(env.CASHFREE_CLIENT_SECRET || "").trim()
  );
}
__name(credentialsConfigured, "credentialsConfigured");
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
__name(cashfreeHeaders, "cashfreeHeaders");
function makeOrderId() {
  return `USOA_${Date.now()}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}
__name(makeOrderId, "makeOrderId");
function validPhone(phone) {
  return /^\d{10}$/.test(String(phone || ""));
}
__name(validPhone, "validPhone");
function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ""));
}
__name(validEmail, "validEmail");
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
__name(createCashfreeOrder, "createCashfreeOrder");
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
__name(portalCheckout, "portalCheckout");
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
__name(getOrderStatus, "getOrderStatus");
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
__name(verifyWebhookSignature, "verifyWebhookSignature");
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

