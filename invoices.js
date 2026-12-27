var MAX_BODY = 3 * 1024 * 1024;
var uuid2 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var fieldNames = "title company address ie gst fssai uam apeda mandi nbb nbbreg phone mobile email buyer buyeraddr exim pan supply inv code dispatchThrough vehicleNo freight payment incoterms loading discharge shipment contact contactno bankname account branch ifsc adcode swift jurisdiction website supplyType exportTax nameFont date".split(" ");
var rowNames = "desc hsn qty unit rate gst packs range netWt grossWt".split(" ");
function reply(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function text(value) {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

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



export {validateInvoice,handleInvoices}
